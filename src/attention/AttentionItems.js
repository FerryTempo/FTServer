/**
 * What needs the owner's attention: problems the server can see (other systems' timetables, keys and live
 * boats), which clear themselves, and data/MaintenanceTasks.js. Shown on the public home page, so items
 * hold no keys, error text or private details. A scheduled task in the Claude app reads it.
 */
import {maintenanceTasks} from '../../data/MaintenanceTasks.js';
import {serviceChanges} from '../../data/systems/ServiceChanges.js';
import {systemFares} from '../../data/systems/SystemFares.js';
import {systemNames, systemRoutes} from '../../data/systems/SystemRoutes.js';
import {kitsapAlertState, uncoveredAlerts} from '../systems/KitsapFeed.js';
import {watchState} from '../systems/ServiceChanges.js';
import {faresThatDiffer} from '../systems/SystemFares.js';
import {
  addDays, coveredThrough, localParts, sailingDayOf, sailingsOnDay, startOf, timetableCovers, timetableOn,
} from '../systems/SystemTimetable.js';
import {auditItems} from '../systems/SailingAudit.js';
import {latestReportTime, systemTimetables} from '../systems/SystemVessels.js';
import {refreshProblems} from '../systems/TimetableRefresh.js';

export const OWNER_TIME_ZONE = 'America/Los_Angeles';
const TIMETABLE_WARNING_DAYS = 14;
// Fares are read again from their sources at least this often.
const FARE_REVIEW_DAYS = 182;
// Items with a date are highlighted from this long before it.
const SOON_DAYS = 3;
// One failed download is often passing; two are a day apart.
const FAILURES_BEFORE_ITEM = 2;
// Checks in a row (hourly) without a service change's text, or without its page.
const MISSING_CHECKS = 2;
const FAILED_CHECKS = 24;
// Kitsap's rider alerts (read every few minutes) unread for this long.
const ALERTS_UNREAD_SECONDS = 24 * 60 * 60;
// No boat has reported though sailings began over an hour ago and go on (AIS can be patchy).
const BOATS_QUIET_SECONDS = 60 * 60;

const serverStartedAt = Math.floor(Date.now() / 1000);

function dateText(isoDate) {
  return new Intl.DateTimeFormat('en-US', {month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC'})
      .format(new Date(`${isoDate}T12:00:00Z`));
}

/**
 * A system's timetable items: ending soon or ended (with no gap-free successor), missing routes, and
 * failed or refused updates.
 * @param {string} systemId - System.
 * @param {object} timetable - Its timetable.
 * @param {string} today - Its sailing day.
 * @param {object} problem - Its refreshProblems entry, if any.
 * @return {Array<object>} Items.
 */
export function timetableItems(systemId, timetable, today, problem) {
  const name = systemNames[systemId];
  const items = [];
  const last = coveredThrough(timetable, today);
  const start = startOf(timetable);
  const next = start > (last || today) ? `the next one starts ${dateText(start)}` : 'no newer one is loaded';
  if (!last) {
    items.push({key: `timetable:${systemId}:ended`, text: `${name}: no timetable for today; ${next}`});
  } else if (last < addDays(today, TIMETABLE_WARNING_DAYS)) {
    items.push({
      key: `timetable:${systemId}:${last}`,
      text: `${name}: timetable ends ${dateText(last)}; ${next}`,
      ...soon(last, today),
    });
  }

  const served = new Set(timetable.trips.map((trip) => trip[0]));
  const missing = Object.keys(systemRoutes)
      .filter((routeId) => systemRoutes[routeId].system === systemId && !served.has(routeId));
  if (missing.length) {
    items.push({
      key: `routes:${systemId}:${missing.join()}`,
      text: `${name}: no sailings for ${missing.map((routeId) => systemRoutes[routeId].routeName).join(', ')} ` +
        (start > today ? `from ${dateText(start)}` : 'in its timetable'),
    });
  }

  if (problem?.refused) {
    items.push({key: `refused:${systemId}`, text: `${name}: timetable update rejected (${problem.refused})`});
  } else if (problem?.failures >= FAILURES_BEFORE_ITEM) {
    items.push({key: `failed:${systemId}`, text: `${name}: timetable updates are failing`});
  }
  return items;
}

/**
 * A system's fare items: prices its feed has changed (now, or in a timetable that's waiting), and fares that
 * are due to be checked with their sources.
 * @param {string} systemId - System.
 * @param {object} timetable - Its newest timetable.
 * @param {string} today - Its sailing day.
 * @param {object} fares - Fares by route.
 * @return {Array<object>} Items.
 */
export function fareItems(systemId, timetable, today, fares = systemFares) {
  const name = systemNames[systemId];
  const routeIds = Object.keys(systemRoutes).filter((routeId) => systemRoutes[routeId].system === systemId);
  const items = [];
  const changed = routeIds.filter((routeId) => faresThatDiffer(routeId, timetable).length);
  if (changed.length) {
    items.push({
      key: `fares:${systemId}:${changed.join()}`,
      text: `${name}: its feed's fares differ from those listed for ${changed.map((routeId) => systemRoutes[routeId].routeName).join(', ')}`,
    });
  }
  const oldest = routeIds.map((routeId) => fares[routeId]?.checked).filter(Boolean).sort()[0];
  if (oldest && addDays(oldest, FARE_REVIEW_DAYS) <= today) {
    items.push({key: `fares:${systemId}:review`, text: `${name}: check its fares again (last checked ${dateText(oldest)})`});
  }
  return items;
}

/**
 * Service changes to look at: each while it's listed, by when to read its page again; and now if the page has
 * changed or can't be read, it has ended, or a newer timetable has taken a temporary one's place.
 * @param {string} today - Pacific date.
 * @param {Array<object>} changes - Service changes.
 * @param {object} timetables - By system.
 * @param {object} watched - Their pages' state (watchState).
 * @return {Array<object>} Items.
 */
export function changeItems(today, changes = serviceChanges, timetables = systemTimetables, watched = watchState) {
  return changes.map((change) => {
    const system = systemRoutes[change.routes[0]].system;
    const state = watched[change.id];
    const version = timetableOn(timetables[system], today).feedVersion;
    const reason = change.until && change.until < today ? 'it has ended: remove it' :
      change.feedVersion && change.feedVersion !== version ? 'there\'s a newer timetable, so it\'s no longer used' :
      state?.missing >= MISSING_CHECKS ? 'its page no longer says so: is it over?' :
      state?.failed >= FAILED_CHECKS ? 'its page can\'t be read' : null;
    return {
      key: `change:${change.id}`,
      text: `${systemNames[system]}: "${change.title}": ${reason || `read its page again by ${dateText(change.recheck)}`}`,
      ...(reason ? {soon: true, overdue: false} : soon(change.recheck, today)),
    };
  });
}

/**
 * Kitsap's rider alerts about one of its ferries, now or ahead, that no service change covers: riders see the
 * notice, but its feeds rarely have the sailings it changes. And whether the alerts can't be read.
 * @param {number} now - Epoch seconds.
 * @param {number} startedAt - When the server started.
 * @param {object} state - kitsapAlertState.
 * @param {Array<object>} changes - Service changes.
 * @return {Array<object>} Items.
 */
export function kitsapAlertItems(now, startedAt, {alerts, readAt} = kitsapAlertState, changes = serviceChanges) {
  const items = uncoveredAlerts(alerts, changes)
      .filter((alert) => !alert.agencyWide && (!alert.periods.length || alert.periods.some(({end}) => !end || end > now)))
      .map((alert) => ({
        key: `kitsap-alert:${alert.id}`,
        text: `${systemNames.kf}: Kitsap's alert "${alert.title}": does it change any sailings?`,
        soon: true,
        overdue: false,
      }));
  if (now - (readAt ?? startedAt) > ALERTS_UNREAD_SECONDS) {
    items.push({key: 'kitsap-alerts:unread', text: `${systemNames.kf}: Kitsap's rider alerts can't be read`});
  }
  return items;
}

/** Whether a dated item is in its last days, or past its date. */
function soon(date, today) {
  return {soon: date <= addDays(today, SOON_DAYS), overdue: date < today};
}

/**
 * Whether a system's sailings are running with no boat reporting: in the last two hours, since the last
 * report (or the server started), one left over an hour ago and another since.
 * @param {Array<number>} departures - Today's departures (epoch seconds).
 * @param {number} lastReport - Its newest boat report, or 0.
 * @param {number} now - Epoch seconds.
 * @param {number} startedAt - When the server started.
 * @return {boolean} True when its boats are missing.
 */
export function boatsAreMissing(departures, lastReport, now, startedAt) {
  const since = Math.max(lastReport, startedAt, now - (2 * BOATS_QUIET_SECONDS));
  const missed = departures.filter((departure) => departure > since && departure <= now);
  return missed.some((departure) => departure <= now - BOATS_QUIET_SECONDS) &&
    missed.some((departure) => departure > now - BOATS_QUIET_SECONDS);
}

/** The maintenance tasks, as items. */
export function taskItems(tasks, today) {
  return tasks.map(({id, text, due}) => ({
    key: `task:${id}`,
    text: due ? `${text} (due ${dateText(due)})` : text,
    ...(due && soon(due, today)),
  }));
}

/**
 * Everything needing attention now.
 * @param {number} now - Epoch seconds.
 * @param {number} startedAt - When the server started.
 * @return {Array<object>} {key, text, soon, overdue}: `soon` in a dated item's last days, `overdue` after.
 */
export function getAttentionItems(now, startedAt = serverStartedAt) {
  const items = [];
  for (const [systemId, timetable] of Object.entries(systemTimetables)) {
    const today = sailingDayOf(now, timetable.timeZone);
    items.push(...timetableItems(systemId, timetable, today, refreshProblems[systemId]));
    items.push(...fareItems(systemId, timetable, today));
    const departures = !timetableCovers(timetable, today) ? [] : Object.keys(systemRoutes)
        .filter((routeId) => systemRoutes[routeId].system === systemId)
        .flatMap((routeId) => sailingsOnDay(timetable, routeId, today).map((sailing) => sailing.departure));
    items.push(...auditItems(systemId, systemNames[systemId], today, now));
    if (boatsAreMissing(departures, latestReportTime(systemId), now, startedAt)) {
      items.push({key: `boats:${systemId}`, text: `${systemNames[systemId]}: sailings are scheduled, but no boat has reported`});
    }
  }
  items.push(...changeItems(localParts(now, OWNER_TIME_ZONE).date));
  items.push(...kitsapAlertItems(now, startedAt));
  if (!process.env.SF511_API_KEY) {
    items.push({
      key: 'key:sf511',
      text: `SF511_API_KEY isn't set: ${systemNames.sfb} and ${systemNames.ggf} can't get new timetables, and ` +
        `${systemNames.sfb} has no 511 boat positions or alerts`,
    });
  }
  return [...items, ...taskItems(maintenanceTasks, localParts(now, OWNER_TIME_ZONE).date)];
}
