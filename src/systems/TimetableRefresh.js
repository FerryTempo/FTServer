/**
 * Keeps the systems' timetables current: daily, each system's GTFS feed is downloaded and rebuilt
 * (GtfsTimetableBuilder.js); a changed timetable replaces the one in use from its first day (until then the
 * old one stays, as its `previous`) and is saved under STATE_DIR, so a restart keeps both. The bundled
 * data/systems files are the fallback. A timetable missing a route waits until the one in use ends
 * (replaceTimetable).
 */
import fs from 'fs';
import path from 'path';
import fetch from 'node-fetch';
import {buildTimetable, systemFeeds, zipReader} from './GtfsTimetableBuilder.js';
import {addDays, sailingDayOf, startOf, supersede, timetableCovers, timetableOn} from './SystemTimetable.js';
import {systemTimetables} from './SystemVessels.js';
import {redactKeys} from './SF511.js';

const REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;
const FIRST_REFRESH_DELAY_MS = 2 * 60 * 1000;
const EXPIRY_WARNING_DAYS = 14;

/** Systems whose last update was refused ({refused}) or failed ({failures}: how many in a row). */
export const refreshProblems = {};

function savedPath(systemId, directory = process.env.STATE_DIR) {
  return directory ? path.join(directory, 'systems', `${systemId}-timetable.json`) : null;
}

/** The routes one timetable has that another doesn't. */
function missingRoutes(timetable, other) {
  const routes = new Set(other.trips.map((trip) => trip[0]));
  return [...new Set(timetable.trips.map((trip) => trip[0]))].filter((routeId) => !routes.has(routeId));
}

/**
 * How a rebuilt timetable replaces the current one. One missing a route the timetable in use has (dropped by
 * the operator, or a feed format change) is held until the one in use ends, so it costs only that route's
 * sailings. It's refused if it's unchanged, has no trips, ends no later than the one in use, or is missing a
 * route a waiting timetable has.
 * @param {object} current - The current timetable, with any `previous`.
 * @param {object} rebuilt - The new one.
 * @param {string} today - The sailing day, 'YYYY-MM-DD'.
 * @return {{refused: string}|{timetable: object, missing: Array<string>}} Why it's refused, or the timetable to
 *     use and the routes it's missing.
 */
export function replaceTimetable(current, rebuilt, today) {
  const {previous, startsOn, ...newest} = current;
  if (JSON.stringify(newest) === JSON.stringify(rebuilt)) return {refused: 'unchanged'};
  if (!rebuilt.trips.length) return {refused: 'no trips'};
  const inUse = timetableOn(current, today);
  const missing = missingRoutes(inUse, rebuilt);
  const missingWaiting = inUse === current ? [] : missingRoutes(current, rebuilt);
  if (missingWaiting.length || (missing.length && rebuilt.validThru <= inUse.validThru)) {
    return {refused: `no trips for ${(missingWaiting.length ? missingWaiting : missing).join(', ')}`};
  }
  const next = missing.length ? {...rebuilt, startsOn: addDays(inUse.validThru, 1)} : rebuilt;
  return {timetable: supersede(current, next, today), missing};
}

/**
 * Whether a saved timetable is used over the bundled one: it reaches as far, and what it has in use today has
 * every bundled route (an update can add one) or the bundled one has run out.
 * @param {object} bundled - The bundled timetable.
 * @param {object} saved - The saved one, with any `previous`.
 * @param {string} today - The sailing day, 'YYYY-MM-DD'.
 * @return {boolean} True to use the saved one.
 */
export function prefersSaved(bundled, saved, today) {
  return saved.validThru >= bundled.validThru &&
    (!missingRoutes(bundled, timetableOn(saved, today)).length || !timetableCovers(bundled, today));
}

/** Use timetables saved by an earlier refresh (see prefersSaved). */
export function loadSavedTimetables(logger, directory = process.env.STATE_DIR) {
  for (const systemId of Object.keys(systemFeeds)) {
    const file = savedPath(systemId, directory);
    if (!file || !fs.existsSync(file)) continue;
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (prefersSaved(systemTimetables[systemId], saved, sailingDayOf(Date.now() / 1000, saved.timeZone))) {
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
  const today = sailingDayOf(Date.now() / 1000, rebuilt.timeZone);
  const {refused, timetable: updated, missing} = replaceTimetable(systemTimetables[systemId], rebuilt, today);
  if (refused) {
    if (refused === 'unchanged') {
      delete refreshProblems[systemId];
    } else {
      refreshProblems[systemId] = {refused};
      logger.error(`${systemId} timetable refresh refused: ${refused}`);
    }
    return false;
  }
  if (missing.length) {
    logger.error(`${systemId} timetable has no trips for ${missing.join(', ')} from ${startOf(updated)}`);
  }
  systemTimetables[systemId] = updated;
  delete refreshProblems[systemId];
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
          .catch((error) => {
            refreshProblems[systemId] = {failures: (refreshProblems[systemId]?.failures || 0) + 1};
            logger.error(`${systemId} timetable refresh failed: ${error.message}`);
          })
          .finally(() => warnIfExpiring(logger));
    }
  };
  setTimeout(refreshAll, FIRST_REFRESH_DELAY_MS);
  setInterval(refreshAll, REFRESH_INTERVAL_MS);
}
