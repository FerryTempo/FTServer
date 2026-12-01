/**
 * Keeps the systems' timetables current: daily, each system's GTFS feed is downloaded and rebuilt
 * (GtfsTimetableBuilder.js); a changed timetable replaces the one in use from its first day (until then the
 * old one stays, as its `previous`) and is saved under STATE_DIR, so a restart keeps both. The bundled data/systems files are the fallback. A rebuilt timetable missing a route the
 * current one has is refused (a feed format change shouldn't empty a route).
 */
import fs from 'fs';
import path from 'path';
import fetch from 'node-fetch';
import {buildTimetable, systemFeeds, zipReader} from './GtfsTimetableBuilder.js';
import {sailingDayOf, supersede} from './SystemTimetable.js';
import {systemTimetables} from './SystemVessels.js';
import {redactKeys} from './SF511.js';

const REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;
const FIRST_REFRESH_DELAY_MS = 2 * 60 * 1000;
const EXPIRY_WARNING_DAYS = 14;

function savedPath(systemId, directory = process.env.STATE_DIR) {
  return directory ? path.join(directory, 'systems', `${systemId}-timetable.json`) : null;
}

function routesOf(timetable) {
  return new Set(timetable.trips.map((trip) => trip[0]));
}

/**
 * Whether a rebuilt timetable may replace the current one: it has every route the current one has, and
 * differs from it.
 * @param {object} current - The timetable in use.
 * @param {object} rebuilt - The new one.
 * @return {string|null} Why it's refused, or null to accept.
 */
export function refusal(current, rebuilt) {
  const rebuiltRoutes = routesOf(rebuilt);
  const missing = [...routesOf(current)].filter((routeId) => !rebuiltRoutes.has(routeId));
  if (missing.length) return `no trips for ${missing.join(', ')}`;
  if (JSON.stringify(current) === JSON.stringify(rebuilt)) return 'unchanged';
  return null;
}

/** Use timetables saved by an earlier refresh, when they reach as far as the bundled ones. */
export function loadSavedTimetables(logger, directory = process.env.STATE_DIR) {
  for (const systemId of Object.keys(systemFeeds)) {
    const file = savedPath(systemId, directory);
    if (!file || !fs.existsSync(file)) continue;
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      const current = systemTimetables[systemId];
      if (saved.validThru >= current.validThru && !refusal(current, saved)) {
        systemTimetables[systemId] = saved;
        logger.info(`${systemId} timetable: saved ${saved.feedVersion} (to ${saved.validThru})`);
      }
    } catch (error) {
      logger.error(`${systemId} saved timetable unreadable: ${error.message}`);
    }
  }
}

/** Download and rebuild one system's timetable; replace and save it when it changed. */
export async function refreshTimetable(systemId, logger) {
  const {url} = systemFeeds[systemId];
  const feedUrl = typeof url === 'function' ? url() : url;
  // No key for the feed (511's): keep the bundled timetable.
  if (!feedUrl) return false;
  const response = await fetch(feedUrl, {signal: AbortSignal.timeout(120000)}).catch((error) => {
    throw new Error(redactKeys(error.message));
  });
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
  const rebuilt = await buildTimetable(systemId, zipReader(Buffer.from(await response.arrayBuffer())));
  const {previous: _, ...current} = systemTimetables[systemId];
  const reason = refusal(current, rebuilt);
  if (reason) {
    if (reason !== 'unchanged') logger.error(`${systemId} timetable refresh refused: ${reason}`);
    return false;
  }
  const today = sailingDayOf(Date.now() / 1000, rebuilt.timeZone);
  const updated = supersede(systemTimetables[systemId], rebuilt, today);
  systemTimetables[systemId] = updated;
  const file = savedPath(systemId);
  if (file) {
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(updated));
    fs.renameSync(`${file}.tmp`, file);
  }
  logger.info(`${systemId} timetable updated: ${rebuilt.feedVersion}, ${rebuilt.trips.length} trips, ` +
    `${rebuilt.validFrom} to ${rebuilt.validThru}${updated.previous ? ', keeping the last until it starts' : ''}`);
  return true;
}

function warnIfExpiring(logger, now = Date.now()) {
  const soon = new Date(now + (EXPIRY_WARNING_DAYS * 24 * 60 * 60 * 1000)).toISOString().slice(0, 10);
  for (const [systemId, timetable] of Object.entries(systemTimetables)) {
    if (timetable.validThru < soon) {
      logger.error(`${systemId} timetable runs out ${timetable.validThru}: its feed hasn't a newer one yet.`);
    }
  }
}

/** Load saved timetables, then refresh every system daily (the first shortly after startup). */
export function startTimetableRefresh(logger) {
  loadSavedTimetables(logger);
  const refreshAll = () => {
    for (const systemId of Object.keys(systemFeeds)) {
      refreshTimetable(systemId, logger)
          .catch((error) => logger.error(`${systemId} timetable refresh failed: ${error.message}`))
          .finally(() => warnIfExpiring(logger));
    }
  };
  setTimeout(refreshAll, FIRST_REFRESH_DELAY_MS);
  setInterval(refreshAll, REFRESH_INTERVAL_MS);
}
