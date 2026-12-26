/**
 * SolarEdge.js
 * ============
 * Solar readings for Bluebird Village from the SolarEdge Monitoring API V2: power now and energy this month.
 *
 * SolarEdge gives a site owner OAuth access only. The owner approves this server once, from /debug/solaredge.
 * Each refresh token works once and expires after 14 days without use, so the newest one is saved under STATE_DIR.
 * https://api-docs.solaredge.com/docs/developer-platform/g09jmvp5t2cok-authentication
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import fetch from 'node-fetch';
import Logger from './Logger.js';

const AUTHORIZE_URL = 'https://connect.solaredge.com/authorize';
const API_URL = 'https://monitoringapi.solaredge.com/v2';
const TOKEN_FILE_NAME = 'solaredge-token.json';
const REQUEST_TIMEOUT_MS = 15000;
const ACCESS_MONTHS = 24;  // the longest SolarEdge allows
const PENDING_APPROVAL_SECONDS = 15 * 60;
const TOKEN_EXPIRY_MARGIN_SECONDS = 60;

// How often to call poll(), which only calls SolarEdge when a reading is due.
export const CHECK_SECONDS = 60;
// The free plan allows 2,000 calls a month. This leaves some for restarts.
const MAX_CALLS_PER_DAY = 58;
// SolarEdge reports power as 15-minute averages, so reading it more often shows nothing new.
const MIN_POWER_POLL_SECONDS = 15 * 60;
const ENERGY_POLL_SECONDS = 3 * 60 * 60;
// Keep polling this long after sunset, for the last of the day's production.
const AFTER_SUNSET_SECONDS = 60 * 60;
const POWER_WINDOW_SECONDS = 3 * 60 * 60;
// SolarEdge runs 15 to 30 minutes behind. Past these ages a reading no longer describes the present.
const POWER_MAX_AGE_SECONDS = 2 * 60 * 60;
const ENERGY_MAX_AGE_SECONDS = 26 * 60 * 60;

const WATTS = {W: 1, KW: 1000, MW: 1000000};
const WATT_HOURS = {WH: 1, KWH: 1000, MWH: 1000000, GWH: 1000000000};

const logger = new Logger();

/** SolarEdge refused the saved approval. Only the site owner can fix it, by approving again. */
export class ApprovalNeededError extends Error {}

/**
 * The settings, or null when solar isn't set up.
 * @param {object} env - The environment, usually process.env.
 * @return {object|null} Settings.
 */
export function getSolarEdgeConfig(env = process.env) {
  const {SOLAREDGE_CLIENT_ID, SOLAREDGE_CLIENT_SECRET, SOLAREDGE_SITE_ID, SOLAREDGE_REDIRECT_URL} = env;
  if (!SOLAREDGE_CLIENT_ID || !SOLAREDGE_CLIENT_SECRET || !SOLAREDGE_SITE_ID || !SOLAREDGE_REDIRECT_URL) {
    return null;
  }
  return {
    clientId: SOLAREDGE_CLIENT_ID,
    clientSecret: SOLAREDGE_CLIENT_SECRET,
    siteId: SOLAREDGE_SITE_ID,
    redirectUrl: SOLAREDGE_REDIRECT_URL,
    timeZone: env.SOLAREDGE_TIME_ZONE || 'America/Boise',
    tokenPath: env.STATE_DIR ? path.join(env.STATE_DIR, TOKEN_FILE_NAME) : null,
  };
}

/** The local calendar month of a time, e.g. "2026-12". */
function getMonth(epochSeconds, timeZone) {
  return new Intl.DateTimeFormat('en-CA', {timeZone, year: 'numeric', month: '2-digit'})
      .format(new Date(epochSeconds * 1000)).slice(0, 7);
}

const toIso = (epochSeconds) => new Date(epochSeconds * 1000).toISOString().replace(/\.\d+Z$/, 'Z');

/** SolarEdge's [{timestamp, value}] as [{epoch, timestamp, value}] in base units, without the empty ones. */
function parseSeries(body, units) {
  const scale = units[String(body?.unit).toUpperCase()];
  if (!Array.isArray(body?.values) || scale === undefined) {
    throw new Error('unexpected SolarEdge response');
  }
  return body.values
      .filter(({value}) => Number.isFinite(value))
      .map(({timestamp, value}) => ({epoch: Date.parse(timestamp) / 1000, timestamp, value: value * scale}))
      .filter(({epoch}) => Number.isFinite(epoch))
      .sort((a, b) => a.epoch - b.epoch);
}

/** Reads one site's solar data, and holds the approval that takes. */
export class SolarEdge {
  /**
   * @param {object} config - From getSolarEdgeConfig.
   * @param {object} options - getSunTimes returns today's {sunrise, sunset} in epoch seconds, or null when unknown.
   *   fetchFn and now are for tests.
   */
  constructor(config, {getSunTimes = () => null, fetchFn = fetch, now = () => Date.now() / 1000} = {}) {
    this.config = config;
    this.getSunTimes = getSunTimes;
    this.fetchFn = fetchFn;
    this.now = now;
    this.token = this.loadToken();
    this.pendingToken = null;
    this.pendingApprovals = new Map();
    this.power = null;
    this.energy = null;
    this.lastPowerPoll = 0;
    this.lastEnergyPoll = 0;
    this.lastError = null;
  }

  // --- approval -----------------------------------------------------------------------------------------------------

  isApproved() {
    return Boolean(this.token?.refreshToken);
  }

  /**
   * Start an approval.
   * @return {object} {url, state}: where to send the owner, and the value their browser must bring back in a cookie.
   */
  startApproval() {
    const now = this.now();
    for (const [state, startedAt] of this.pendingApprovals) {
      if (now - startedAt > PENDING_APPROVAL_SECONDS) this.pendingApprovals.delete(state);
    }
    const state = crypto.randomBytes(24).toString('hex');
    this.pendingApprovals.set(state, now);
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: this.config.clientId,
      redirect_uri: this.config.redirectUrl,
      scope: 'SITE_DATA',
      access_duration: String(ACCESS_MONTHS),
      state,
    });
    return {url: `${AUTHORIZE_URL}?${query}`, state};
  }

  /**
   * Finish an approval. SolarEdge doesn't reliably return the state, so the browser's cookie carries it. Without that
   * check, anyone could replace the approval with one for their own site.
   * @param {object} query - The callback's query: code, and maybe site_id and state.
   * @param {string|undefined} cookieState - The state from the browser's cookie.
   */
  async finishApproval(query, cookieState) {
    const startedAt = this.pendingApprovals.get(cookieState);
    if (startedAt === undefined || this.now() - startedAt > PENDING_APPROVAL_SECONDS ||
        (query.state && query.state !== cookieState)) {
      throw new Error('This approval was not started here, or took too long. Please start again.');
    }
    this.pendingApprovals.delete(cookieState);
    if (typeof query.code !== 'string' || !query.code) {
      throw new Error('SolarEdge did not approve access.');
    }
    if (query.site_id && String(query.site_id) !== this.config.siteId) {
      throw new Error(`That approval is for site ${Number(query.site_id)}, not ${this.config.siteId}.`);
    }
    await this.requestToken({
      grant_type: 'authorization_code',
      code: query.code,
      redirect_uri: this.config.redirectUrl,
    });
    this.lastError = null;
    this.lastPowerPoll = 0;
    this.lastEnergyPoll = 0;
  }

  // --- tokens -------------------------------------------------------------------------------------------------------

  loadToken() {
    if (!this.config.tokenPath) return null;
    try {
      return JSON.parse(fs.readFileSync(this.config.tokenPath, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') logger.error(`Could not read the SolarEdge approval: ${error.message}`);
      return null;
    }
  }

  saveToken(token) {
    this.token = token;
    if (!this.config.tokenPath) return;
    try {
      const temporaryPath = `${this.config.tokenPath}.tmp`;
      fs.mkdirSync(path.dirname(this.config.tokenPath), {recursive: true});
      fs.writeFileSync(temporaryPath, JSON.stringify(token), {mode: 0o600});
      fs.renameSync(temporaryPath, this.config.tokenPath);
    } catch (error) {
      logger.error(`Could not save the SolarEdge approval: ${error.message}`);
    }
  }

  async requestToken(parameters) {
    const response = await this.fetchFn(`${API_URL}/oauth2/token`, {
      method: 'POST',
      headers: {'Accept': 'application/json', 'Content-Type': 'application/json'},
      body: JSON.stringify({
        ...parameters, client_id: this.config.clientId, client_secret: this.config.clientSecret,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const body = await response.json().catch(() => null);
    if (response.status === 400 || response.status === 401) {
      throw new ApprovalNeededError(`SolarEdge refused the approval (${body?.error || response.status})`);
    }
    if (!response.ok || !body?.access_token) {
      throw new Error(`SolarEdge token request failed: HTTP ${response.status}`);
    }
    this.saveToken({
      accessToken: body.access_token,
      refreshToken: body.refresh_token || this.token?.refreshToken,
      expiresAt: this.now() + (Number(body.expires_in) || 0),
    });
  }

  /** Renew the access token. Callers share one request, since a refresh token works only once. */
  refreshToken() {
    if (!this.pendingToken) {
      this.pendingToken = this.requestToken({grant_type: 'refresh_token', refresh_token: this.token.refreshToken})
          .catch((error) => {
            if (error instanceof ApprovalNeededError) this.saveToken(null);
            throw error;
          })
          .finally(() => {
            this.pendingToken = null;
          });
    }
    return this.pendingToken;
  }

  // --- readings -----------------------------------------------------------------------------------------------------

  async get(resource, query) {
    if (this.now() >= this.token.expiresAt - TOKEN_EXPIRY_MARGIN_SECONDS) {
      await this.refreshToken();
    }
    const request = () => this.fetchFn(
        `${API_URL}/sites/${encodeURIComponent(this.config.siteId)}/${resource}?${new URLSearchParams(query)}`, {
          headers: {'Accept': 'application/json', 'Authorization': `Bearer ${this.token.accessToken}`},
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
    let response = await request();
    if (response.status === 401) {
      await this.refreshToken();
      response = await request();
    }
    if (!response.ok) {
      throw new Error(`SolarEdge ${resource} request failed: HTTP ${response.status}`);
    }
    return response.json();
  }

  async pollPower() {
    const now = this.now();
    const series = parseSeries(await this.get('power', {
      from: toIso(now - POWER_WINDOW_SECONDS), to: toIso(now), resolution: 'QUARTER_HOUR', unit: 'W',
    }), WATTS);
    if (series.length > 0) {
      const {epoch, value} = series[series.length - 1];
      this.power = {watts: Math.max(0, value), measuredAt: epoch};
    }
  }

  async pollEnergy() {
    const now = this.now();
    const month = getMonth(now, this.config.timeZone);
    // From a day before the month in UTC, so it starts early enough in any time zone. Only this month is kept.
    const from = (Date.parse(`${month}-01T00:00:00Z`) / 1000) - (24 * 60 * 60);
    const series = parseSeries(await this.get('energy', {
      from: toIso(from), to: toIso(now), resolution: 'MONTH', unit: 'WH',
    }), WATT_HOURS);
    const wattHours = series
        .filter(({epoch}) => getMonth(epoch, this.config.timeZone) === month)
        .reduce((sum, {value}) => sum + value, 0);
    this.energy = {wattHours, month, fetchedAt: now};
    this.lastEnergyPoll = now;
  }

  /** Whether the sun is up: true, false, or null when the sun times aren't known. */
  isDaylight(marginSeconds = 0) {
    const sun = this.getSunTimes();
    // Out-of-date sun times say nothing about today.
    if (!sun?.sunrise || !sun?.sunset || Math.abs(this.now() - sun.sunrise) > 26 * 60 * 60) return null;
    return this.now() >= sun.sunrise && this.now() <= sun.sunset + marginSeconds;
  }

  /** Seconds between power readings, to spread a day's calls over its daylight: 15 minutes in winter, 19 in June. */
  getPowerPollSeconds() {
    const sun = this.getSunTimes();
    // Without today's sun times, polling goes on all night.
    const pollingSeconds = this.isDaylight() === null ? 24 * 60 * 60 : sun.sunset - sun.sunrise + AFTER_SUNSET_SECONDS;
    const energyCalls = Math.ceil(pollingSeconds / ENERGY_POLL_SECONDS);
    return Math.max(MIN_POWER_POLL_SECONDS, pollingSeconds / (MAX_CALLS_PER_DAY - energyCalls));
  }

  /** Read what is due. Never throws: a failure is logged and shown on /debug/solaredge. */
  async poll() {
    if (!this.isApproved() || this.now() - this.lastPowerPoll < this.getPowerPollSeconds()) return;
    if (this.power && this.energy && this.isDaylight(AFTER_SUNSET_SECONDS) === false) return;
    this.lastPowerPoll = this.now();
    try {
      await this.pollPower();
      if (this.now() - this.lastEnergyPoll >= ENERGY_POLL_SECONDS) await this.pollEnergy();
      this.lastError = null;
    } catch (error) {
      this.lastError = error.message;
      logger.error(`SolarEdge: ${error.message}`);
    }
  }

  /**
   * The readings for the device. A value that isn't known is null, never an old one or 0.
   * @return {object} {currentPowerWatts, energyMonthWattHours, lastUpdate}
   */
  getReadings() {
    const now = this.now();
    let currentPowerWatts = null;
    if (this.power && now - this.power.measuredAt <= POWER_MAX_AGE_SECONDS) {
      currentPowerWatts = Math.round(this.power.watts);
    }
    let energyMonthWattHours = null;
    if (this.energy && now - this.energy.fetchedAt <= ENERGY_MAX_AGE_SECONDS) {
      // The new month starts at zero, before the first reading of its first morning.
      const isThisMonth = this.energy.month === getMonth(now, this.config.timeZone);
      energyMonthWattHours = isThisMonth ? Math.round(this.energy.wattHours) : 0;
    }
    // At night the array makes nothing, whatever the last reading was. Without an approval, nothing is known.
    if (this.isApproved() && this.isDaylight() === false) {
      currentPowerWatts = 0;
    }
    return {currentPowerWatts, energyMonthWattHours, lastUpdate: Math.floor(now)};
  }
}
