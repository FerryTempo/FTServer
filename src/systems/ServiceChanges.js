/**
 * Applies service changes (data/systems/ServiceChanges.js) to the timetables, and watches their source pages.
 */
import fetch from 'node-fetch';
import {serviceChanges} from '../../data/systems/ServiceChanges.js';

/**
 * The changes in effect on a route and sailing day.
 * @param {string} routeId - System route.
 * @param {string} sailingDay - 'YYYY-MM-DD'.
 * @param {Array<object>} changes - Service changes.
 * @return {Array<object>} Those in effect.
 */
export function changesOn(routeId, sailingDay, changes = serviceChanges) {
  return changes.filter((change) => change.routes.includes(routeId) && sailingDay >= change.from &&
    (!change.until || sailingDay <= change.until));
}

function seconds(time) {
  const [hours, minutes] = time.split(':').map(Number);
  return ((hours * 60) + minutes) * 60;
}

/**
 * A day's sailings with the route's changes.
 * @param {string} routeId - Route.
 * @param {string} sailingDay - 'YYYY-MM-DD'.
 * @param {Array<object>} sailings - The timetable's sailings that day.
 * @param {string} feedVersion - Its version.
 * @param {Function} instant - Seconds from the day's start -> epoch seconds.
 * @param {Array<object>} changes - Service changes.
 * @return {{running: Array<object>, cancelled: Array<object>}} Sailings that run, and that don't.
 */
export function withChanges(routeId, sailingDay, sailings, feedVersion, instant, changes = serviceChanges) {
  let running = sailings;
  const cancelled = [];
  const weekday = (new Date(`${sailingDay}T12:00:00Z`).getUTCDay() + 6) % 7;
  for (const change of changesOn(routeId, sailingDay, changes)) {
    if (change.cancelled) return {running: [], cancelled: [...cancelled, ...running]};
    if (change.cancelledTimes) {
      const off = (sailing) => change.cancelledTimes[sailing.from]?.some((time) => instant(seconds(time)) === sailing.departure);
      cancelled.push(...running.filter(off));
      running = running.filter((sailing) => !off(sailing));
    }
    // Not on a day without service (a holiday), nor over a newer timetable.
    if (change.weekdays && weekday < 5 && running.length && change.feedVersion === feedVersion) {
      const terminals = new Set(running.flatMap((sailing) => [sailing.from, sailing.to]));
      const second = [...terminals].find((terminal) => terminal !== change.first);
      const sailing = (from, to, departure, arrival) => ({
        from, to, departure: instant(seconds(departure)), arrival: instant(seconds(arrival)), block: change.id, tripId: null,
      });
      running = change.weekdays.flatMap(([leavesFirst, atSecond, leavesSecond, atFirst]) => [
        sailing(change.first, second, leavesFirst, atSecond),
        sailing(second, change.first, leavesSecond, atFirst),
      ]);
    }
  }
  return {running, cancelled};
}

/** How many checks in a row each change's page was without its text (`missing`) or unreadable (`failed`). */
export const watchState = {};

/** A page's visible text, on one line: no markup, comments (which can hold old notices) or scripts. */
export function visibleText(page) {
  return page
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;|&#160;/g, ' ')
      .replace(/\s+/g, ' ');
}

/** Read each change's page and note whether it still says so. Nothing is lifted: a redesign looks the same. */
export async function checkSources(logger, changes = serviceChanges, fetchPage = fetch) {
  const pages = {};
  for (const change of changes) {
    const state = watchState[change.id] ??= {missing: 0, failed: 0};
    try {
      pages[change.source.url] ??= fetchPage(change.source.url, {signal: AbortSignal.timeout(30000)})
          .then(async (response) => {
            if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
            return visibleText(await response.text());
          });
      state.missing = (await pages[change.source.url]).includes(change.watch) ? 0 : state.missing + 1;
      state.failed = 0;
      if (state.missing === 1) logger.error(`${change.source.url} no longer says "${change.watch}"`);
    } catch (error) {
      state.failed++;
      if (state.failed === 1) logger.error(`${change.source.url} couldn't be read: ${error.message}`);
    }
  }
}

const CHECK_INTERVAL_MS = 60 * 60 * 1000;

/** Check the changes' pages soon after startup, then hourly. */
export function startSourceChecks(logger) {
  if (!serviceChanges.length) return;
  setTimeout(() => checkSources(logger), 60 * 1000);
  setInterval(() => checkSources(logger), CHECK_INTERVAL_MS);
}
