/**
 * A ferry system's published timetable (data/systems/<system>-timetable.json, built from GTFS by
 * scripts/build-system-timetables.js): which sailings run on a given day, at real instants in the
 * system's time zone. Sailing days run 3:00 to 3:00 local, as WSF's (and the app's timeline).
 */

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
 * A route's sailings in one sailing day, by departure.
 * @param {object} timetable - A system timetable.
 * @param {string} routeId - Route.
 * @param {string} sailingDay - 'YYYY-MM-DD' (3:00 to 3:00 local).
 * @return {Array<object>} {from, to, departure, arrival, block, tripId} (epoch seconds).
 */
export function sailingsOnDay(timetable, routeId, sailingDay) {
  // Polled every few seconds for the same days: keep each day's list (a few hundred at most).
  const cacheKey = `${timetable.system}|${timetable.feedVersion}|${routeId}|${sailingDay}`;
  if (!sailingCache.has(cacheKey)) {
    if (sailingCache.size > 500) sailingCache.clear();
    sailingCache.set(cacheKey, computeSailingsOnDay(timetable, routeId, sailingDay));
  }
  return sailingCache.get(cacheKey);
}

const sailingCache = new Map();

function computeSailingsOnDay(timetable, routeId, sailingDay) {
  const {timeZone} = timetable;
  const dayStart = gtfsInstant(sailingDay, SAILING_DAY_START_SECONDS, timeZone);
  const dayEnd = gtfsInstant(addDays(sailingDay, 1), SAILING_DAY_START_SECONDS, timeZone);
  const sailings = [];
  // Service dates around the day: GTFS days start at midnight, and times can pass 24:00.
  for (const serviceDate of [addDays(sailingDay, -1), sailingDay, addDays(sailingDay, 1)]) {
    for (const [route, serviceId, block, from, departure, to, arrival, tripId] of timetable.trips) {
      if (route !== routeId || !serviceRuns(timetable.services[serviceId], serviceDate)) continue;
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
 * Whether the timetable covers a day (between its feed's first and last dates).
 * @param {object} timetable - A system timetable.
 * @param {string} sailingDay - 'YYYY-MM-DD'.
 * @return {boolean} True when covered.
 */
export function timetableCovers(timetable, sailingDay) {
  return sailingDay >= timetable.validFrom && sailingDay <= timetable.validThru;
}

export const SECONDS_PER_DAY = DAY_SECONDS;
