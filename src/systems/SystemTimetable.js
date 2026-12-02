/**
 * A ferry system's published timetable (data/systems/<system>-timetable.json, built from GTFS by
 * scripts/build-system-timetables.js): which sailings run on a given day, at real instants in the
 * system's time zone. Sailing days run 3:00 to 3:00 local, as WSF's (and the app's timeline).
 */

import {withChanges} from './ServiceChanges.js';

const SAILING_DAY_START_SECONDS = 3 * 60 * 60;
const DAY_SECONDS = 24 * 60 * 60;
const formatters = new Map();

function formatter(timeZone) {
  if (!formatters.has(timeZone)) {
    formatters.set(timeZone, new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      weekday: 'short',
    }));
  }
  return formatters.get(timeZone);
}

/**
 * The local calendar fields of an instant.
 * @param {number} epochSeconds - Instant.
 * @param {string} timeZone - IANA zone.
 * @return {object} {date: 'YYYY-MM-DD', weekday: 0 (Monday) to 6, seconds: from local midnight, offset}.
 */
export function localParts(epochSeconds, timeZone) {
  const parts = Object.fromEntries(formatter(timeZone).formatToParts(new Date(epochSeconds * 1000))
      .map((part) => [part.type, part.value]));
  const seconds = (Number(parts.hour) * 3600) + (Number(parts.minute) * 60) + Number(parts.second);
  const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)) / 1000 + seconds;
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    weekday: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(parts.weekday),
    seconds,
    // Seconds the zone is ahead of UTC at this instant.
    offset: asUtc - Math.floor(epochSeconds),
  };
}

/** The date `days` after an ISO date. */
export function addDays(isoDate, days) {
  const date = new Date(`${isoDate}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * The instant of a GTFS time on a service date: GTFS measures from noon minus 12 hours, so times keep
 * their clock meaning across daylight-saving changes.
 * @param {string} isoDate - Service date.
 * @param {number} gtfsSeconds - Seconds (may pass 24:00).
 * @param {string} timeZone - IANA zone.
 * @return {number} Epoch seconds.
 */
export function gtfsInstant(isoDate, gtfsSeconds, timeZone) {
  const noonUtc = Date.parse(`${isoDate}T12:00:00Z`) / 1000;
  const localNoon = noonUtc - localParts(noonUtc, timeZone).offset;
  return localNoon - (12 * 3600) + gtfsSeconds;
}

/**
 * The sailing day (3:00 to 3:00 local) an instant falls in.
 * @param {number} epochSeconds - Instant.
 * @param {string} timeZone - IANA zone.
 * @return {string} 'YYYY-MM-DD'.
 */
export function sailingDayOf(epochSeconds, timeZone) {
  const parts = localParts(epochSeconds, timeZone);
  return parts.seconds < SAILING_DAY_START_SECONDS ? addDays(parts.date, -1) : parts.date;
}

/**
 * Whether a GTFS service runs on a date.
 * @param {object} service - {days, start, end, add, remove}.
 * @param {string} isoDate - Date.
 * @return {boolean} True when it runs.
 */
export function serviceRuns(service, isoDate) {
  if (!service) return false;
  if (service.remove.includes(isoDate)) return false;
  if (service.add.includes(isoDate)) return true;
  if (!service.start || isoDate < service.start || isoDate > service.end) return false;
  const weekday = (new Date(`${isoDate}T12:00:00Z`).getUTCDay() + 6) % 7;
  return service.days[weekday] === 1;
}

/**
 * The first date a timetable applies: its feed's first date, or its first service's when that's later
 * (feeds are often published before they start), or `startsOn` when it's held back (TimetableRefresh.js).
 * @param {object} timetable - A system timetable.
 * @return {string} 'YYYY-MM-DD'.
 */
export function startOf(timetable) {
  const first = Object.values(timetable.services)
      .flatMap((service) => [...(service.days.some(Boolean) ? [service.start] : []), ...service.add])
      .filter(Boolean).sort()[0];
  return [timetable.validFrom, first, timetable.startsOn].filter(Boolean).sort().pop();
}

/**
 * The timetable for a date: the one it replaces (`previous`, see supersede) until it starts.
 * @param {object} timetable - A system timetable.
 * @param {string} isoDate - Date.
 * @return {object} The timetable in use that date.
 */
export function timetableOn(timetable, isoDate) {
  return timetable.previous && isoDate < startOf(timetable) ? timetableOn(timetable.previous, isoDate) : timetable;
}

/**
 * The last date of the timetable in use on a date: its own, or the day before the next one starts.
 * @param {object} timetable - A system timetable.
 * @param {string} isoDate - Date.
 * @return {string} 'YYYY-MM-DD'.
 */
export function lastDateOn(timetable, isoDate) {
  let last = timetable.validThru;
  for (let next = timetable; next.previous && isoDate < startOf(next); next = next.previous) {
    const dayBefore = addDays(startOf(next), -1);
    last = next.previous.validThru < dayBefore ? next.previous.validThru : dayBefore;
  }
  return last;
}

/**
 * A new timetable that keeps the one in use until it starts, and through its first sailing day, whose
 * small hours are the day before's service. One that hadn't started is dropped: the new one replaces it.
 * @param {object} current - The timetable being replaced.
 * @param {object} next - The new one.
 * @param {string} sailingDay - Today, 'YYYY-MM-DD'.
 * @return {object} The new timetable, with `previous` while it's needed.
 */
export function supersede(current, next, sailingDay) {
  const {previous: _, ...replacement} = next;
  if (startOf(replacement) < sailingDay) return replacement;
  const inUse = timetableOn(current, sailingDay);
  return {...replacement, previous: inUse.previous ? supersede(inUse.previous, inUse, sailingDay) : inUse};
}

/**
 * A route's sailings in one sailing day, by departure, with its service changes: those that run.
 * @param {object} timetable - A system timetable.
 * @param {string} routeId - Route.
 * @param {string} sailingDay - 'YYYY-MM-DD' (3:00 to 3:00 local).
 * @return {Array<object>} {from, to, departure, arrival, block, tripId} (epoch seconds).
 */
export function sailingsOnDay(timetable, routeId, sailingDay) {
  const {running} = dayOf(timetable, routeId, sailingDay);
  const off = feedCancelled.get(timetable);
  return off?.size ? running.filter((sailing) => !off.has(sailing.tripId)) : running;
}

/**
 * A route's cancelled sailings in one sailing day (ServiceChanges.js), as sailingsOnDay's.
 * @param {object} timetable - A system timetable.
 * @param {string} routeId - Route.
 * @param {string} sailingDay - 'YYYY-MM-DD'.
 * @return {Array<object>} Sailings that won't run.
 */
export function cancelledOnDay(timetable, routeId, sailingDay) {
  const {running, cancelled} = dayOf(timetable, routeId, sailingDay);
  const off = feedCancelled.get(timetable);
  return off?.size ? [...cancelled, ...running.filter((sailing) => off.has(sailing.tripId))] : cancelled;
}

// Trips a real-time feed has cancelled (Kitsap's trip updates), by timetable: tripId -> when last seen. Kept a
// day, as feeds drop a trip once its time has passed; a trip seen running again is restored.
const feedCancelled = new WeakMap();
const FEED_CANCELLED_SECONDS = 30 * 60 * 60;

/**
 * Record a feed's cancelled trips and the trips it lists as running.
 * @param {object} timetable - The system's timetable.
 * @param {Array<string>} cancelled - Trip IDs cancelled.
 * @param {Array<string>} running - Trip IDs it lists as running.
 * @param {number} now - Epoch seconds.
 */
export function setFeedCancellations(timetable, cancelled, running, now) {
  if (!feedCancelled.has(timetable)) feedCancelled.set(timetable, new Map());
  const off = feedCancelled.get(timetable);
  for (const tripId of running) off.delete(tripId);
  for (const tripId of cancelled) off.set(tripId, now);
  for (const [tripId, seen] of off) if (now - seen > FEED_CANCELLED_SECONDS) off.delete(tripId);
}

function dayOf(timetable, routeId, sailingDay) {
  // Polled every few seconds for the same days: keep each day's list (a few hundred at most).
  // Kept by timetable, not feed version: a feed can change without a new version.
  if (!sailingCache.has(timetable)) sailingCache.set(timetable, new Map());
  const days = sailingCache.get(timetable);
  const cacheKey = `${routeId}|${sailingDay}`;
  if (!days.has(cacheKey)) {
    if (days.size > 500) days.clear();
    days.set(cacheKey, withChanges(
        routeId,
        sailingDay,
        computeSailingsOnDay(timetable, routeId, sailingDay),
        timetableOn(timetable, sailingDay).feedVersion,
        (seconds) => gtfsInstant(sailingDay, seconds, timetable.timeZone),
    ));
  }
  return days.get(cacheKey);
}

const sailingCache = new WeakMap();

/**
 * A day's schedule strings: each sailing's run, numbered from 1 on each route. A run is one boat's sailings
 * back and forth on the route (its GTFS block), whichever boat that is. It ends where the block goes to
 * another route or doesn't leave from where it arrived; a sailing without a block is a run of its own.
 * @param {object} timetable - A system timetable.
 * @param {Array<string>} routeIds - All its routes (blocks can serve several).
 * @param {string} sailingDay - 'YYYY-MM-DD' (3:00 to 3:00 local).
 * @return {object} Route ID -> its sailings (as sailingsOnDay) with `run`.
 */
export function runsOnDay(timetable, routeIds, sailingDay) {
  const counts = {};
  const lastOfBlock = new Map();
  const runs = Object.fromEntries(routeIds.map((routeId) => [routeId, []]));
  const sailings = routeIds
      .flatMap((routeId) => sailingsOnDay(timetable, routeId, sailingDay).map((sailing) => ({...sailing, routeId})))
      .sort((first, second) => first.departure - second.departure);
  for (const {routeId, ...sailing} of sailings) {
    const last = sailing.block ? lastOfBlock.get(sailing.block) : null;
    const run = last?.routeId === routeId && last.to === sailing.from ?
      last.run : counts[routeId] = (counts[routeId] || 0) + 1;
    if (sailing.block) lastOfBlock.set(sailing.block, {routeId, to: sailing.to, run});
    runs[routeId].push({...sailing, run});
  }
  return runs;
}

function computeSailingsOnDay(timetable, routeId, sailingDay) {
  const {timeZone} = timetable;
  const dayStart = gtfsInstant(sailingDay, SAILING_DAY_START_SECONDS, timeZone);
  const dayEnd = gtfsInstant(addDays(sailingDay, 1), SAILING_DAY_START_SECONDS, timeZone);
  const sailings = [];
  // Service dates around the day: GTFS days start at midnight, and times can pass 24:00.
  for (const serviceDate of [addDays(sailingDay, -1), sailingDay, addDays(sailingDay, 1)]) {
    const {trips, services} = timetableOn(timetable, serviceDate);
    for (const [route, serviceId, block, from, departure, to, arrival, tripId] of trips) {
      if (route !== routeId || !serviceRuns(services[serviceId], serviceDate)) continue;
      const departureInstant = gtfsInstant(serviceDate, departure, timeZone);
      if (departureInstant < dayStart || departureInstant >= dayEnd) continue;
      sailings.push({
        from,
        to,
        departure: departureInstant,
        arrival: gtfsInstant(serviceDate, arrival, timeZone),
        block,
        tripId: tripId ?? null,
      });
    }
  }
  return sailings.sort((first, second) => first.departure - second.departure || first.from.localeCompare(second.from));
}

/**
 * Whether the timetable in use on a day covers it (between its feed's first and last dates).
 * @param {object} timetable - A system timetable.
 * @param {string} sailingDay - 'YYYY-MM-DD'.
 * @return {boolean} True when covered.
 */
export function timetableCovers(timetable, sailingDay) {
  const {validFrom, validThru} = timetableOn(timetable, sailingDay);
  return sailingDay >= validFrom && sailingDay <= validThru;
}

/**
 * The last date covered without a gap from a day on, by the timetable in use and those waiting after it.
 * @param {object} timetable - A system timetable.
 * @param {string} isoDate - First day.
 * @return {string|null} 'YYYY-MM-DD', or null when the first day isn't covered.
 */
export function coveredThrough(timetable, isoDate) {
  let last = null;
  for (let day = isoDate; timetableCovers(timetable, day); day = addDays(last, 1)) {
    last = lastDateOn(timetable, day);
  }
  return last;
}

export const SECONDS_PER_DAY = DAY_SECONDS;
