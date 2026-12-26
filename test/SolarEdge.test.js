import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import { getSolarEdgeConfig, SolarEdge } from '../src/SolarEdge.js';
import { createSolarEdgeRouter } from '../src/SolarEdgeRoutes.js';

const epoch = (iso) => Date.parse(iso) / 1000;
const SUNRISE = epoch('2026-12-28T08:20-07:00');
const SUNSET = epoch('2026-12-28T17:10-07:00');
const NOON = epoch('2026-12-28T12:00-07:00');

const reply = (status, body) => ({status, ok: status < 300, json: async () => body});

/** A stand-in for SolarEdge, whose refresh tokens work once, as the real ones do. */
class FakeSolarEdge {
  constructor() {
    this.calls = [];
    this.issued = 0;
    this.accessToken = null;
    this.refreshToken = null;
    this.power = {unit: 'W', values: []};
    this.energy = {unit: 'WH', values: [{timestamp: '2026-12-01T00:00:00-07:00', value: 500000}]};
    this.status = 200;
  }

  async fetch(url, options = {}) {
    const {pathname, searchParams} = new URL(url);
    const resource = pathname.split('/').pop();
    this.calls.push({resource, query: Object.fromEntries(searchParams)});
    if (resource === 'token') {
      const body = JSON.parse(options.body);
      const valid = body.client_secret === 'secret' &&
        (body.grant_type === 'authorization_code' ? body.code === 'good' : body.refresh_token === this.refreshToken);
      if (!valid) return reply(400, {error: 'invalid_grant'});
      this.issued += 1;
      this.accessToken = `access${this.issued}`;
      this.refreshToken = `refresh${this.issued}`;
      return reply(200, {access_token: this.accessToken, refresh_token: this.refreshToken, expires_in: 7200});
    }
    if (this.status !== 200) return reply(this.status, {});
    if (options.headers.Authorization !== `Bearer ${this.accessToken}`) return reply(401, {});
    return reply(200, this[resource]);
  }

  count(resource) {
    return this.calls.filter((call) => call.resource === resource).length;
  }
}

describe('SolarEdge', () => {
  let directory;
  let fake;
  let now;
  let sun;
  let config;

  const create = () => new SolarEdge(config, {fetchFn: fake.fetch.bind(fake), now: () => now, getSunTimes: () => sun});
  const createApproved = async () => {
    const solar = create();
    await solar.finishApproval({code: 'good', site_id: '4489250'}, solar.startApproval().state);
    return solar;
  };

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'solaredge-'));
    fake = new FakeSolarEdge();
    now = NOON;
    sun = {sunrise: SUNRISE, sunset: SUNSET};
    config = getSolarEdgeConfig({
      SOLAREDGE_CLIENT_ID: 'client', SOLAREDGE_CLIENT_SECRET: 'secret', SOLAREDGE_SITE_ID: '4489250',
      SOLAREDGE_REDIRECT_URL: 'https://example.com/solaredge/callback', STATE_DIR: directory,
    });
    fake.power.values = [
      {timestamp: '2026-12-28T11:15:00-07:00', value: 8000},
      {timestamp: '2026-12-28T11:30:00-07:00', value: 9000},
      {timestamp: '2026-12-28T11:45:00-07:00', value: null},
    ];
  });

  afterEach(() => fs.rmSync(directory, {recursive: true, force: true}));

  test('is off until every setting is there', () => {
    expect(getSolarEdgeConfig({SOLAREDGE_CLIENT_ID: 'client'})).toBeNull();
  });

  test('reads the newest power and this month\'s energy', async () => {
    const solar = await createApproved();
    fake.energy = {unit: 'KWH', values: [
      {timestamp: '2026-11-01T00:00:00-06:00', value: 900}, {timestamp: '2026-12-01T00:00:00-07:00', value: 500.5},
    ]};
    await solar.poll();
    expect(solar.getReadings()).toEqual({currentPowerWatts: 9000, energyMonthWattHours: 500500, lastUpdate: NOON});
  });

  test('reports null, not 0, before there is any data', async () => {
    const solar = create();
    await solar.poll();
    expect(solar.getReadings()).toMatchObject({currentPowerWatts: null, energyMonthWattHours: null});
    expect(fake.calls).toHaveLength(0);
  });

  test('reports zero power at night', async () => {
    const solar = await createApproved();
    await solar.poll();
    now = SUNSET + 60;
    expect(solar.getReadings()).toMatchObject({currentPowerWatts: 0, energyMonthWattHours: 500000});
  });

  test('does not call SolarEdge at night', async () => {
    const solar = await createApproved();
    await solar.poll();
    const calls = fake.calls.length;
    now = SUNSET + (2 * 60 * 60);
    await solar.poll();
    expect(fake.calls).toHaveLength(calls);
  });

  test('stops reporting power when readings stop in daylight', async () => {
    const solar = await createApproved();
    await solar.poll();
    now += 3 * 60 * 60;
    await solar.poll();
    expect(solar.getReadings()).toMatchObject({currentPowerWatts: null, energyMonthWattHours: 500000});
  });

  test('starts a new month at zero', async () => {
    now = epoch('2026-12-31T16:00-07:00');
    sun = {sunrise: epoch('2026-12-31T08:20-07:00'), sunset: epoch('2026-12-31T17:12-07:00')};
    const solar = await createApproved();
    await solar.poll();
    now = epoch('2026-12-31T23:59-07:00');
    expect(solar.getReadings().energyMonthWattHours).toBe(500000);
    now = epoch('2027-01-01T00:01-07:00');
    expect(solar.getReadings().energyMonthWattHours).toBe(0);
  });

  test('keeps the last readings through a short outage and recovers', async () => {
    const solar = await createApproved();
    await solar.poll();
    fake.status = 503;
    now += 30 * 60;
    await solar.poll();
    expect(solar.lastError).toMatch('503');
    expect(solar.getReadings().currentPowerWatts).toBe(9000);
    fake.status = 200;
    now += 15 * 60;
    await solar.poll();
    expect(solar.lastError).toBeNull();
  });

  test('a restart carries on with the renewed token', async () => {
    const first = await createApproved();
    now += 3 * 60 * 60;
    await first.poll();
    expect(fake.issued).toBe(2);
    now += 3 * 60 * 60;
    const second = create();
    await second.poll();
    expect(second.lastError).toBeNull();
    expect(fake.issued).toBe(3);
    expect(fs.statSync(config.tokenPath).mode & 0o077).toBe(0);
  });

  test('renews once when a token is refused, even with two requests at the same time', async () => {
    const solar = await createApproved();
    fake.accessToken = 'revoked';
    await Promise.all([solar.pollPower(), solar.pollEnergy()]);
    expect(fake.issued).toBe(2);
  });

  test('asks for a new approval when the old one has ended', async () => {
    const solar = await createApproved();
    fake.refreshToken = 'someone else renewed it';
    now += 3 * 60 * 60;
    await solar.poll();
    expect(solar.isApproved()).toBe(false);
    expect(create().isApproved()).toBe(false);
  });

  test('keeps the approval when SolarEdge is only unreachable', async () => {
    const solar = await createApproved();
    now += 3 * 60 * 60;
    solar.fetchFn = async () => {
      throw new Error('timeout');
    };
    await solar.poll();
    expect(solar.isApproved()).toBe(true);
  });

  /** Run the minute check for a day, and return the calls made and the longest daytime gap between power readings. */
  const runDay = async (solar, midnight) => {
    const before = fake.count('power') + fake.count('energy');
    const powerTimes = [];
    for (now = midnight; now < midnight + (24 * 60 * 60); now += 60) {
      const count = fake.count('power');
      await solar.poll();
      if (fake.count('power') > count) powerTimes.push(now);
    }
    const gaps = powerTimes.slice(1).map((time, i) => time - powerTimes[i]);
    return {calls: fake.count('power') + fake.count('energy') - before, longestGap: Math.max(...gaps)};
  };

  test('reads power every 15 minutes in winter', async () => {
    const solar = await createApproved();
    await solar.poll();
    const {calls, longestGap} = await runDay(solar, epoch('2026-12-28T00:00-07:00'));
    expect(longestGap).toBe(15 * 60);
    expect(calls * 31).toBeLessThan(1900);
  });

  test('stays inside the free plan on the longest day', async () => {
    sun = {sunrise: epoch('2027-06-21T05:58-06:00'), sunset: epoch('2027-06-21T21:23-06:00')};
    now = epoch('2027-06-20T21:00-06:00');
    const solar = await createApproved();
    await solar.poll();
    const {calls, longestGap} = await runDay(solar, epoch('2027-06-21T00:00-06:00'));
    expect(calls * 31).toBeLessThan(1900);
    expect(longestGap).toBeLessThanOrEqual(20 * 60);
  });

  test('stays inside the free plan when the sun times are unknown', async () => {
    sun = null;
    const solar = await createApproved();
    const {calls} = await runDay(solar, epoch('2026-12-28T00:00-07:00'));
    expect(calls * 31).toBeLessThan(1900);
  });

  test('waits for the next reading after a failure', async () => {
    const solar = await createApproved();
    fake.status = 429;
    await solar.poll();
    now += 60;
    await solar.poll();
    expect(fake.count('power')).toBe(1);
  });

  test('refuses an approval it did not start', async () => {
    const solar = create();
    const {state} = solar.startApproval();
    await expect(solar.finishApproval({code: 'good'}, undefined)).rejects.toThrow('not started here');
    await expect(solar.finishApproval({code: 'good', state: 'other'}, state)).rejects.toThrow('not started here');
    await expect(solar.finishApproval({code: 'good', site_id: '1'}, state)).rejects.toThrow('site 1');
    await expect(solar.finishApproval({code: 'good'}, state)).rejects.toThrow('not started here');  // used up
    expect(solar.isApproved()).toBe(false);
  });

  describe('routes', () => {
    let server;
    let base;

    const listen = async (solar) => {
      server = express().use(createSolarEdgeRouter(solar)).listen(0);
      await new Promise((resolve) => server.once('listening', resolve));
      base = `http://localhost:${server.address().port}`;
    };

    afterEach(() => server.close());

    test('an owner can approve access, and the device gets readings', async () => {
      await listen(create());
      const start = await fetch(`${base}/debug/solaredge/approve`, {redirect: 'manual'});
      const target = new URL(start.headers.get('location'));
      expect(target.origin + target.pathname).toBe('https://connect.solaredge.com/authorize');
      expect(target.searchParams.get('redirect_uri')).toBe('https://example.com/solaredge/callback');
      expect(start.headers.get('set-cookie')).toMatch(/HttpOnly; Secure; SameSite=Lax/);

      const cookie = start.headers.get('set-cookie').split(';')[0];
      const done = await fetch(`${base}/solaredge/callback?code=good&site_id=4489250`, {headers: {cookie}});
      expect(done.status).toBe(200);
      const readings = await (await fetch(`${base}/api/v1/solar/bluebird`)).json();
      expect(readings.currentPowerWatts).toBe(9000);
    });

    test('a callback without the cookie is refused', async () => {
      await listen(create());
      expect((await fetch(`${base}/solaredge/callback?code=good`)).status).toBe(400);
      expect(fake.count('token')).toBe(0);
    });

    test('no page shows a secret', async () => {
      const solar = await createApproved();
      await solar.poll();
      await listen(solar);
      const page = await (await fetch(`${base}/debug/solaredge`)).text();
      expect(page).not.toMatch(/secret|access1|refresh1/);
    });

    test('answers 503 when solar is not set up', async () => {
      await listen(null);
      expect((await fetch(`${base}/api/v1/solar/bluebird`)).status).toBe(503);
    });
  });
});
