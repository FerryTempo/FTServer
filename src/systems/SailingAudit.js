/**
 * The sailing audit, for every route of the other systems: once a sailing's time has passed, whether a
 * boat was seen leaving on it, and if not, the likeliest reason: a boat the server hid (or didn't match)
 * moving on the route then, an operator alert, or none seen. Also two boats given one sailing. Sailings
 * while the server wasn't running, or no boat was reporting, aren't judged. For /debug/audit and Needs
 * attention; SystemVessels reports each pass.
 */
import {systemRoutes} from '../../data/systems/SystemRoutes.js';
import {distanceToPathKm} from './RouteGeometry.js';
import {localParts} from './SystemTimetable.js';

// A sailing is judged this long after its time (boats can leave up to 45 minutes late).
export const SETTLE_SECONDS = 45 * 60;
// A boat moving this near a sailing's time (before it, or until it's judged) may have been on it.
const BEFORE_SECONDS = 10 * 60;
// Hidden or unmatched boats this fast, this near a route's path, are moving on it.
const MOVING_KNOTS = 5;
const ON_ROUTE_KM = 0.5;
// The same boat on the same route is one movement within this long.
const MOVE_SECONDS = 15 * 60;
// Passes further apart than this, or no boat reporting for this long, leave a gap nothing is judged in.
const GAP_SECONDS = 3 * 60;
const FRESH_SECONDS = 10 * 60;
const KEEP_DAYS = 2;
// Needs attention lists a route with this many sailings without a boat seen (one can be a real cancellation),
// and a route where none of this many watched sailings had a boat, whatever the reason (an alert in effect
// all day hid that San Francisco Bay Ferry's Short Hop has no boat the server knows).
const UNSEEN_FOR_ITEM = 2;
const NONE_LEFT_FOR_ITEM = 3;

/** systemId -> {watchedAt, gaps: [[from, to]], days: {day: {sailings, left, moves, doubles, alerted}}} */
let audits = {};

function routesOf(systemId) {
  return Object.keys(systemRoutes).filter((routeId) => systemRoutes[routeId].system === systemId);
}

function nearestRoute(systemId, position) {
  return routesOf(systemId)
      .map((routeId) => ({routeId, km: distanceToPathKm([position.lat, position.lon], systemRoutes[routeId].path)}))
      .filter((entry) => entry.km <= ON_ROUTE_KM)
      .sort((first, second) => first.km - second.km)[0]?.routeId ?? null;
}

/**
 * Record what a system's pass saw.
 * @param {string} systemId - System.
 * @param {number} now - Epoch seconds.
 * @param {object} seen - {sailingDay, today (routeId -> sailings), shown ([{boat, state, routeId}]), hidden
 *     ([{boat, position, reason}], boats with fresh positions the server didn't show), positions (all its
 *     boats' latest), alerted (routeIds with an alert or operator message now)}.
 */
export function observeSystem(systemId, now, {sailingDay, today, shown, hidden, positions, alerted}) {
  const audit = audits[systemId] ??= {watchedAt: null, gaps: [], days: {}};
  if (positions.some((position) => now - position.time < FRESH_SECONDS)) {
    if (audit.watchedAt === null || now - audit.watchedAt > GAP_SECONDS) {
      audit.gaps.push([audit.watchedAt ?? 0, now]);
      audit.gaps = audit.gaps.filter(([, to]) => now - to < (KEEP_DAYS + 1) * 86400);
    }
    audit.watchedAt = now;
  }
  const day = audit.days[sailingDay] ??= {sailings: {}, left: {}, moves: [], doubles: {}, alerted: {}};
  for (const old of Object.keys(audit.days).sort().slice(0, -KEEP_DAYS)) delete audit.days[old];
  for (const routeId of routesOf(systemId)) {
    day.sailings[routeId] = (today[routeId] || []).map((sailing) => [sailing.from, sailing.departure]);
  }
  for (const routeId of alerted) day.alerted[routeId] = true;

  const onSailing = {};
  for (const {boat, state, routeId} of shown) {
    const departure = state.docked ? state.claim : state.sailing;
    if (departure) {
      const key = `${routeId}|${state.terminal}|${departure}`;
      (onSailing[key] ??= new Set()).add(boat.name);
    }
    if (!state.docked && state.sailing) {
      day.left[`${routeId}|${state.terminal}|${state.sailing}`] ??= {name: boat.name, leftAt: state.leftAt};
    }
  }
  for (const [key, names] of Object.entries(onSailing)) {
    if (names.size > 1) day.doubles[key] = [...names].sort();
  }

  const moving = [
    ...hidden.map(({boat, position, reason}) => ({boat, position, reason})),
    ...shown.filter(({state}) => !state.docked && !state.sailing)
        .map(({boat, position}) => ({boat, position, reason: 'shown, but on no sailing'})),
  ];
  for (const {boat, position, reason} of moving) {
    if ((position.speed ?? 0) < MOVING_KNOTS || now - position.time > FRESH_SECONDS) continue;
    const routeId = nearestRoute(systemId, position);
    if (!routeId) continue;
    const last = day.moves.findLast((move) => move.name === boat.name && move.routeId === routeId);
    if (last && position.time - last.to < MOVE_SECONDS) {
      last.to = position.time;
    } else {
      day.moves.push({routeId, name: boat.name, reason, from: position.time, to: position.time});
    }
  }
}

function watched(audit, from, to, now) {
  const gaps = [...audit.gaps];
  if (audit.watchedAt === null || now - audit.watchedAt > GAP_SECONDS) gaps.push([audit.watchedAt ?? 0, now]);
  return !gaps.some(([start, end]) => start < to && end > from);
}

/**
 * Each route's sailings judged so far on a system's sailing day.
 * @return {object} routeId -> {judged, left, unwatched, missing: [{from, departure, reason}], moves, doubles}.
 */
export function judgeDay(systemId, sailingDay, now) {
  const audit = audits[systemId];
  const day = audit?.days[sailingDay];
  if (!day) return {};
  return Object.fromEntries(Object.entries(day.sailings).map(([routeId, sailings]) => {
    const result = {judged: 0, left: 0, unwatched: 0, missing: [],
      moves: day.moves.filter((move) => move.routeId === routeId),
      doubles: Object.entries(day.doubles).filter(([key]) => key.startsWith(`${routeId}|`))
          .map(([key, names]) => ({from: key.split('|')[1], departure: Number(key.split('|')[2]), names}))};
    for (const [from, departure] of sailings) {
      if (departure + SETTLE_SECONDS > now) continue;
      result.judged++;
      if (day.left[`${routeId}|${from}|${departure}`]) {
        result.left++;
      } else if (!watched(audit, departure - BEFORE_SECONDS, departure + SETTLE_SECONDS, now)) {
        result.unwatched++;
      } else {
        const move = result.moves.find((candidate) => candidate.from <= departure + SETTLE_SECONDS &&
          candidate.to >= departure - BEFORE_SECONDS);
        result.missing.push({from, departure, reason: move ? `${move.name} moved on the route (${move.reason})` :
          day.alerted[routeId] ? 'an alert was in effect' : 'no boat seen'});
      }
    }
    return [routeId, result];
  }));
}

function clock(epochSeconds, routeId) {
  const seconds = localParts(epochSeconds, systemRoutes[routeId].timeZone).seconds;
  return `${String(Math.floor(seconds / 3600)).padStart(2, '0')}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}`;
}

/**
 * For /debug/audit: every system's days, each route's judged sailings, with local times.
 * @param {number} now - Epoch seconds.
 * @return {object} systemId -> day -> routeId -> summary.
 */
export function getAudit(now) {
  return Object.fromEntries(Object.entries(audits).map(([systemId, audit]) => [systemId, Object.fromEntries(
      Object.keys(audit.days).sort().reverse().map((sailingDay) => [sailingDay, Object.fromEntries(
          Object.entries(judgeDay(systemId, sailingDay, now)).map(([routeId, result]) => [routeId, {
            judged: result.judged,
            left: result.left,
            unwatched: result.unwatched,
            missing: result.missing.map(({from, departure, reason}) =>
              `${from} ${clock(departure, routeId)}: ${reason}`),
            moves: result.moves.map(({name, reason, from, to}) =>
              `${name} ${clock(from, routeId)}-${clock(to, routeId)}: ${reason}`),
            doubles: result.doubles.map(({from, departure, names}) =>
              `${from} ${clock(departure, routeId)}: ${names.join(', ')}`),
          }]))])),
  ]));
}

/**
 * Needs attention items for a system's sailing day: sailings with no boat seen while a boat the server hid
 * or didn't match moved on the route, several with no boat seen, and two boats on one sailing.
 * @return {Array<object>} {key, text}.
 */
export function auditItems(systemId, systemName, sailingDay, now) {
  const items = [];
  for (const [routeId, result] of Object.entries(judgeDay(systemId, sailingDay, now))) {
    const name = `${systemName}, ${systemRoutes[routeId].routeName}`;
    const times = (missing) => missing.slice(0, 4).map(({departure}) => clock(departure, routeId)).join(', ') +
      (missing.length > 4 ? '…' : '');
    const explained = result.missing.filter(({reason}) => reason.includes('moved on the route'));
    const unseen = result.missing.filter(({reason}) => reason === 'no boat seen');
    if (explained.length) {
      items.push({key: `audit:${routeId}:moved`, text: `${name}: ${explained.length} sailing` +
        `${explained.length > 1 ? 's' : ''} today (${times(explained)}) had no boat shown, but ` +
        `${explained[0].reason}: see /debug/audit`});
    }
    const watched = result.judged - result.unwatched;
    if (!result.left && watched >= NONE_LEFT_FOR_ITEM) {
      items.push({key: `audit:${routeId}:none`, text: `${name}: none of its ${watched} sailings watched today had ` +
        'a boat leaving: is its boat in the fleet, and reporting? See /debug/audit'});
    } else if (unseen.length >= UNSEEN_FOR_ITEM) {
      items.push({key: `audit:${routeId}:unseen`, text: `${name}: ${unseen.length} sailings today ` +
        `(${times(unseen)}) had no boat seen leaving: cancelled, or a boat missing? See /debug/audit`});
    }
    if (result.doubles.length) {
      items.push({key: `audit:${routeId}:doubles`, text: `${name}: two boats were given one sailing ` +
        `(${clock(result.doubles[0].departure, routeId)}): see /debug/audit`});
    }
  }
  return items;
}

/** For StatePersistence. */
export function exportAudit() {
  return audits;
}

/**
 * Restore exportAudit's output, keeping only routes the server still has: saved state can outlive a renamed or
 * removed route (Kitsap's kff-* became kf-*), and a system no longer watched never has its old days dropped.
 */
export function importAudit(state) {
  audits = {};
  if (!state || typeof state !== 'object') return;
  for (const [systemId, audit] of Object.entries(state)) {
    const routes = new Set(routesOf(systemId));
    if (!routes.size || !audit || typeof audit !== 'object') continue;
    const known = (key) => routes.has(key.split('|')[0]);
    const keep = (object) => Object.fromEntries(Object.entries(object || {}).filter(([key]) => known(key)));
    audits[systemId] = {...audit, days: Object.fromEntries(Object.entries(audit.days || {}).map(([sailingDay, day]) =>
      [sailingDay, {...day, sailings: keep(day.sailings), left: keep(day.left), doubles: keep(day.doubles),
        alerted: keep(day.alerted), moves: (day.moves || []).filter((move) => routes.has(move.routeId))}]))};
  }
}

/** Forget everything (tests). */
export function resetAudit() {
  audits = {};
}
