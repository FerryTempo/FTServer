/**
 * Ferry systems WSDOT doesn't serve (King County Water Taxi, Staten Island Ferry): their boats' live
 * positions and published timetables, turned into WSDOT-shaped vessel records and daily schedules so
 * FerryTempo.processFerryData treats them as it does WSF's (delays, logs, ETAs, pings, Live Activities).
 *
 * Neither system publishes which boat makes which sailing, so this decides it as WSF's feed would:
 * a boat at a terminal is on the next sailing from it that no other boat there or arriving sooner can make;
 * once it leaves, it's on that sailing until it docks. Spare boats laid up at a terminal take a sailing
 * only when no running boat can, and are off duty meanwhile.
 */
import fs from 'fs';
import path from 'path';
import {fileURLToPath} from 'url';
import {systemRoutes, systemTerminals} from '../../data/systems/SystemRoutes.js';
import {changesOn} from './ServiceChanges.js';
import {faresFor} from './SystemFares.js';
import {boatForFeedId, systemFleets} from '../../data/systems/SystemFleets.js';
import {distanceKm, distanceToPathKm} from './RouteGeometry.js';
import {exportAudit, importAudit, observeSystem, resetAudit} from './SailingAudit.js';
import {setFeedCancellations} from './SystemTimetable.js';
import {
  addDays, cancelledOnDay, gtfsInstant, lastDateOn, localParts, runsOnDay, sailingDayOf, sailingsOnDay, timetableCovers, timetableOn,
} from './SystemTimetable.js';

const dataDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'data', 'systems');

/** Timetables by system, from data/systems/<system>-timetable.json. */
export const systemTimetables = Object.fromEntries(Object.keys(systemFleets).map((systemId) => [
  systemId,
  JSON.parse(fs.readFileSync(path.join(dataDir, `${systemId}-timetable.json`), 'utf8')),
]));

// A boat this close to a terminal, and this slow, is docked there.
const DOCK_RADIUS_KM = 0.3;
const DOCK_SPEED_KNOTS = 2;
// Docked boats stay docked until they're clearly away (positions jitter at the dock).
const UNDOCK_RADIUS_KM = 0.4;
// Positions older than this, or this far from the route, mean the boat isn't running (a yard, a drydock).
// AIS reports in New York harbour can be many minutes apart, so this is longer than a crossing.
const STALE_SECONDS = 30 * 60;
const OFF_ROUTE_KM = 1.5;
// A boat that has crossed within this long is running; otherwise it's a spare.
const ACTIVE_SECONDS = 2 * 60 * 60;
// The least time at the dock between sailings.
const TURNAROUND_SECONDS = 4 * 60;
// A docked boat is still on a sailing this long past its departure time (running late).
const LATE_SECONDS = 45 * 60;
// A spare takes a sailing only when no running boat can leave within this of its time.
const SPARE_SECONDS = 10 * 60;
// A departure this far from its sailing's time isn't that sailing (an empty move).
const SAILING_EARLY_SECONDS = 30 * 60;
const SAILING_LATE_SECONDS = 3 * 60 * 60;
// A boat that has just left a terminal docks there again only once it has stopped close in.
const REDOCK_SECONDS = 5 * 60;
const REDOCK_RADIUS_KM = 0.15;
// A boat still this long away from every dock, reporting no trip, is laid up (San Francisco Bay Ferry's
// maintenance berths at Alameda Point) and left out.
const LAID_UP_SECONDS = 15 * 60;
// A trip a feed still reports this long after it was due in is finished: Kitsap's keeps a boat's last trip
// (Solano, 2 December 2026: on the 8:45 from Kingston, due 9:24, it stayed "on" it at its layover berth past
// 10:25, shown underway on Kingston at 3%). The trip then decides nothing.
const FINISHED_TRIP_SECONDS = 15 * 60;
// A boat its operator lists out of service is shown only while it carries sailings: claimed for one, or
// this long from the departure of the last one it left on (King County's relief boats run sailings unlisted).
const UNLISTED_SAILING_SECONDS = 45 * 60;
// A docked boat has left only once it's this far from its dock, or this fast: one manoeuvring at the berth,
// or a position jumping there, isn't leaving (Lady Swift at Bremerton, 2 December 2026: 36 seconds after
// docking it "left" on the 8:05, 13 minutes early, and its real 8:06 departure then had no sailing). Its
// departure time is its first report off the berth.
const LEAVE_CONFIRM_KM = 0.8;
const LEAVE_CONFIRM_KNOTS = 6;
// On a route, distance and speed are measured as progress toward the route's other terminal: a boat moving
// between berths or to a layup spot isn't crossing (Marchi at St. George, 2 December 2026: 1.02 km out at up to
// 9.7 knots, never more than 0.15 km closer to Whitehall; real departures were 0.93 km closer at their first
// report). Beyond LEAVE_FAR_KM it has left, whichever way (Solano's layover berth, 1.8 km from Pier 50).
const LEAVE_MOVING_PROGRESS_KM = 0.3;
const LEAVE_FAR_KM = 1.5;

// Whether a docked boat off its berth has left: by its progress toward the far terminal of any of its system's
// routes from this dock (several share Pier 50).
function hasLeft(systemId, state, position) {
  const dock = systemTerminals[state.terminal];
  const km = distanceKm([position.lat, position.lon], [dock.lat, dock.lon]);
  const others = routeIdsOf(systemId).filter((routeId) => systemRoutes[routeId].terminals.includes(state.terminal))
      .flatMap((routeId) => systemRoutes[routeId].terminals.filter((abbrev) => abbrev !== state.terminal))
      .map((abbrev) => systemTerminals[abbrev]).filter(Boolean);
  if (!others.length || km >= LEAVE_FAR_KM) {
    return km >= LEAVE_CONFIRM_KM || (position.speed ?? 0) >= LEAVE_CONFIRM_KNOTS;
  }
  const progress = Math.max(...others.map((other) => distanceKm([dock.lat, dock.lon], [other.lat, other.lon]) -
    distanceKm([position.lat, position.lon], [other.lat, other.lon])));
  return progress >= LEAVE_CONFIRM_KM ||
    ((position.speed ?? 0) >= LEAVE_CONFIRM_KNOTS && progress >= LEAVE_MOVING_PROGRESS_KM);
}
// A boat underway this close to a dock and this slow has docked: AIS reports can be minutes apart, so the one
// report while it's in may catch it arriving or leaving (Guy V. Molinari at Whitehall, 2 December 2026: 0.21 km,
// 2.5 knots; the stricter DOCK_SPEED_KNOTS missed it, and its round trip with it).
const ARRIVE_DOCK_KNOTS = 5;
// Underway longer than this many crossings, a boat must have docked and left again between reports.
const MISSED_CROSSINGS = 2;
// Each boat's raw positions this long, for /debug/positions and replaying a morning through this code.
const POSITION_HISTORY_SECONDS = 8 * 60 * 60;
// Boats leave up to this long before a sailing's time and are still on it.
const EARLY_LEAVE_SECONDS = 3 * 60;
// Dead reckoning for boats underway between reports: from this old, and no further than this share of
// the route (only a report docks a boat).
const DEAD_RECKONING_MIN_SECONDS = 20;
const DEAD_RECKONING_LIMIT = 0.95;
// How much newer than an AIS position a feed position must be to replace it.
const FEED_GRACE_SECONDS = 90;

const latestPositions = {};
// Each system's trip updates (Kitsap's): {time, byVessel: vesselId -> [{tripId, departure, arrivals}]}.
const tripFeeds = {};
// Trip updates older than this are ignored (the feed is polled every 30 seconds).
const TRIP_FEED_SECONDS = 2 * 60;
// '<system>|<vesselId>' -> raw positions, oldest first, kept POSITION_HISTORY_SECONDS.
const positionHistory = {};
// The trip and route each boat's operator feed last gave (San Francisco Bay Ferry's 511): carried onto AIS
// positions, which have neither, for FEED_TRIP_SECONDS.
const feedTrips = {};
// Each system's boats by GTFS block for the sailing day: '<system>|<day>' -> block -> {vesselId, slot}.
const blockBoats = {};
const FEED_TRIP_SECONDS = 5 * 60;
// The operator's in-service flag by boat (King County's feed), whichever source the position is from.
const operatorInService = {};
const vesselState = {};
const takenSailings = {};
const systemMessages = {};
// Route alerts from a GTFS-realtime feed (Metro's, for the Water Taxi), by system: route ID -> alerts.
const feedAlerts = {};
// Feed vessels no fleet boat matches, by system: vehicle ID -> latest position. A boat the fleet lacks, or whose
// feed ID it doesn't recognise, is otherwise dropped unseen (Kitsap's Enetai on Southworth, 2026-12-01).
const unmatchedFeedBoats = {};

function routeIdsOf(systemId) {
  return Object.keys(systemRoutes).filter((routeId) => systemRoutes[routeId].system === systemId);
}

function wsdotDate(epochSeconds) {
  return epochSeconds ? `/Date(${Math.round(epochSeconds * 1000)}-0000)/` : null;
}

/**
 * Record boats' latest positions.
 * @param {string} systemId - 'kcwt' or 'sif'.
 * @param {Array<object>} positions - {mmsi, lat, lon, speed (knots), heading, time (epoch s),
 *     inService (optional, from the operator), routeHint (optional route id)}.
 */
export function updatePositions(systemId, positions) {
  const fleet = systemFleets[systemId] || [];
  latestPositions[systemId] ??= {};
  for (const position of positions) {
    const boat = (position.mmsi && fleet.find((candidate) => String(candidate.mmsi) === String(position.mmsi))) ||
      (position.vehicleId ? boatForFeedId(fleet, position.vehicleId) : null);
    if (!Number.isFinite(position.lat) || !Number.isFinite(position.lon) || !position.time) continue;
    if (!boat) {
      // Buses share Kitsap's feed, under numeric IDs; a vehicle on a ferry route's trip is a boat whatever its ID.
      if (position.source !== 'ais' && position.vehicleId &&
        (/^[a-z]/i.test(String(position.vehicleId)) || position.routeHint)) {
        (unmatchedFeedBoats[systemId] ??= {})[position.vehicleId] = {...position};
      }
      continue;
    }
    if (typeof position.inService === 'boolean') {
      operatorInService[boat.vesselId] = position.inService;
    }
    if (position.source !== 'ais' && (position.tripId || position.routeHint)) {
      feedTrips[boat.vesselId] = {tripId: position.tripId || null, routeHint: position.routeHint || null,
        time: position.time};
    }
    const previous = latestPositions[systemId][boat.vesselId];
    // AIS (to the second) outranks the operator's feed (to the minute): a feed position stamped a
    // minute later can be older, and would put a boat that has left back at the dock.
    const outranked = previous?.source === 'ais' && position.source !== 'ais' &&
      position.time < previous.time + FEED_GRACE_SECONDS;
    if (!previous || (position.time >= previous.time && !outranked)) {
      latestPositions[systemId][boat.vesselId] = {...position};
    }
    const history = positionHistory[`${systemId}|${boat.vesselId}`] ??= [];
    if (history.at(-1)?.time !== position.time || history.at(-1)?.source !== position.source) {
      history.push({time: position.time, lat: position.lat, lon: position.lon, speed: position.speed ?? null,
        heading: position.heading ?? null, source: position.source || null, tripId: position.tripId || null,
        routeHint: position.routeHint || null, inService: position.inService ?? null});
      while (history.length && history[0].time < position.time - POSITION_HISTORY_SECONDS) history.shift();
    }
  }
}

/** A position without the trip (and its route) it reports, if that trip was due in FINISHED_TRIP_SECONDS ago. */
function withoutFinishedTrip(position, today) {
  if (!position?.tripId) return position;
  const legs = Object.values(today).flat().filter((sailing) => sailing.tripId === position.tripId);
  if (!legs.length || position.time <= Math.max(...legs.map((sailing) => sailing.arrival)) + FINISHED_TRIP_SECONDS) {
    return position;
  }
  return {...position, tripId: null, routeHint: null};
}

/** An AIS position with the trip and route the operator's feed gave the boat lately. */
function withFeedTrip(position, vesselId) {
  const feedTrip = feedTrips[vesselId];
  if (!position || position.source !== 'ais' || !feedTrip || position.time - feedTrip.time > FEED_TRIP_SECONDS) {
    return position;
  }
  return {...position, tripId: position.tripId ?? feedTrip.tripId, routeHint: position.routeHint ?? feedTrip.routeHint};
}

/**
 * A system's trip updates (Kitsap's, from KitsapFeed.kitsapTripUpdates): the boat named for each trip, the
 * trip's first departure (until it leaves) and predicted arrivals, and the trips cancelled.
 * @param {string} systemId - System.
 * @param {{trips: Array<object>, cancelled: Array<string>}} updates - Trips and cancelled trip IDs.
 * @param {number} now - Epoch seconds.
 */
export function updateTripUpdates(systemId, {trips, cancelled}, now) {
  const fleet = systemFleets[systemId] || [];
  const byVessel = new Map();
  for (const trip of trips) {
    const boat = trip.vehicleId ? boatForFeedId(fleet, trip.vehicleId) : null;
    if (!boat) continue;
    if (!byVessel.has(boat.vesselId)) byVessel.set(boat.vesselId, []);
    byVessel.get(boat.vesselId).push(trip);
  }
  tripFeeds[systemId] = {time: now, byVessel};
  if (systemTimetables[systemId]) {
    setFeedCancellations(systemTimetables[systemId], cancelled, trips.map((trip) => trip.tripId), now);
  }
}

/** The feed's predicted arrival at a terminal for the trip a boat underway is on (its own, else one under way). */
function predictedArrival(systemId, vesselId, position, terminal, now) {
  const trip = feedTripsOf(systemId, vesselId, now).find((candidate) => candidate.arrivals[terminal] &&
    (position.tripId ? candidate.tripId === position.tripId : !candidate.departure));
  const arrival = trip?.arrivals[terminal];
  return arrival && arrival > now - 5 * 60 ? arrival : null;
}

/** A boat's trips in the system's trip updates, if they're current. */
function feedTripsOf(systemId, vesselId, now) {
  const feed = tripFeeds[systemId];
  return feed && now - feed.time < TRIP_FEED_SECONDS ? feed.byVessel.get(vesselId) || [] : [];
}

/** The trip the feed names a boat for next: the earliest it hasn't left on, other than the one it reports. */
function nextFeedTripId(systemId, vesselId, position, now) {
  return feedTripsOf(systemId, vesselId, now)
      .filter((trip) => trip.departure && trip.tripId !== position.tripId)
      .sort((first, second) => first.departure - second.departure)[0]?.tripId ?? null;
}

/**
 * The operator's service message (King County's "Water Taxi Alert"), for RouteAlerts.
 * @param {string} systemId - System.
 * @param {object|null} message - {title, text} or null.
 */
export function updateSystemMessage(systemId, message) {
  systemMessages[systemId] = message;
}

function dockedTerminal(systemId, state, position) {
  const point = [position.lat, position.lon];
  const terminals = [...new Set(routeIdsOf(systemId).flatMap((routeId) => systemRoutes[routeId].terminals))];
  const nearest = terminals
      .map((abbrev) => ({abbrev, km: distanceKm(point, [systemTerminals[abbrev].lat, systemTerminals[abbrev].lon])}))
      .sort((first, second) => first.km - second.km)[0];
  if (!nearest) return null;
  if (!state.docked && state.terminal === nearest.abbrev && state.leftAt &&
      position.time - state.leftAt < REDOCK_SECONDS &&
      (nearest.km > REDOCK_RADIUS_KM || (position.speed ?? 0) > 0.5)) {
    return null;
  }
  if (state.docked && state.terminal === nearest.abbrev && nearest.km <= UNDOCK_RADIUS_KM &&
      (position.speed ?? 0) <= DOCK_SPEED_KNOTS * 1.5) {
    return nearest.abbrev;
  }
  const knots = state.docked ? DOCK_SPEED_KNOTS : ARRIVE_DOCK_KNOTS;
  return nearest.km <= DOCK_RADIUS_KM && (position.speed ?? 0) <= knots ? nearest.abbrev : null;
}

/** The route a boat is on: from its dock if only one route uses it, else the nearest path (sticky). */
function routeFor(systemId, boat, state, position, terminal, today) {
  const routeIds = routeIdsOf(systemId).filter((routeId) => !boat.routes || boat.routes.includes(routeId));
  const point = [position.lat, position.lon];
  // The feed's route for the boat's trip: one route, or a trip's legs (San Francisco Bay Ferry's).
  const hints = [].concat(position.routeHint || []);
  if (position.tripId) {
    // A boat reporting its trip is on the trip's leg from where it's docked, or from the dock it left.
    const from = terminal || state.terminal;
    const leg = routeIds.find((routeId) => today[routeId]?.some((sailing) => sailing.tripId === position.tripId &&
      sailing.from === from));
    if (leg) return leg;
    const [hint] = hints;
    if (hints.length === 1 && routeIds.includes(hint) && (!terminal || systemRoutes[hint].terminals.includes(terminal))) {
      return hint;
    }
  }
  if (terminal) {
    const serving = routeIds.filter((routeId) => systemRoutes[routeId].terminals.includes(terminal));
    if (serving.length === 1) return serving[0];
    if (serving.includes(state.route)) return state.route;
    const hinted = serving.find((routeId) => hints.includes(routeId));
    if (hinted) return hinted;
    return serving.find((routeId) => today[routeId]?.length) || serving[0];
  }
  const distances = routeIds.map((routeId) => ({routeId, km: distanceToPathKm(point, systemRoutes[routeId].path)}))
      .sort((first, second) => first.km - second.km);
  if (!distances.length || distances[0].km > OFF_ROUTE_KM) return null;
  const current = distances.find((entry) => entry.routeId === state.route);
  // Keep the route the boat was on unless it's clearly on another's path (paths share their Seattle end).
  if (current && current.km <= distances[0].km + 0.4) return current.routeId;
  return distances[0].routeId;
}

/** Whether a boat is on a sailing: claimed for one, or recently left on one. */
function carriesSailings(state, now) {
  return Boolean(state.docked ? state.claim : state.sailing) ||
    Boolean(state.sailing && now - state.sailing < UNLISTED_SAILING_SECONDS);
}

function otherTerminal(routeId, terminal) {
  const [first, second] = systemRoutes[routeId].terminals;
  return terminal === first ? second : first;
}

/** The terminal a boat underway left, from its heading when it wasn't seen leaving. */
function departedTerminalByHeading(routeId, position) {
  const [first, second] = systemRoutes[routeId].terminals.map((abbrev) => systemTerminals[abbrev]);
  const bearing = (Math.atan2((second.lon - first.lon) * Math.cos(first.lat * Math.PI / 180), second.lat - first.lat) *
    180 / Math.PI + 360) % 360;
  const difference = Math.abs((((position.heading ?? 0) - bearing) % 360 + 540) % 360 - 180);
  return difference < 90 ? systemRoutes[routeId].terminals[0] : systemRoutes[routeId].terminals[1];
}

function takenKey(routeId, terminal, sailingDay) {
  return `${routeId}|${terminal}|${sailingDay}`;
}

/**
 * Which docked boat is on which sailing: each upcoming sailing from the terminal goes to the running boat
 * there (or arriving) that can leave soonest; a spare only when none can leave within SPARE_SECONDS.
 * @return {Map} vesselId -> scheduled departure (epoch seconds).
 */
function claimSailings(allSailings, boats, now) {
  const claims = new Map();
  // A boat reporting the trip it's on (Kitsap's feed) has that sailing, whatever else.
  const bound = boats.filter((boat) => boat.docked && boat.tripSailing);
  for (const boat of bound) claims.set(boat.vesselId, boat.tripSailing);
  const pool = boats.filter((boat) => !bound.includes(boat)).map((boat) => ({...boat}));
  const sailings = allSailings.filter((sailing) => !bound.some((boat) => boat.tripSailing === sailing.departure));
  for (const sailing of sailings) {
    if (!pool.some((boat) => boat.docked)) break;
    // A boat keeps the sailing it was on until it leaves. A sailing already due otherwise goes only to a
    // running boat that was at the dock by then (late); one ahead, to a running boat that can leave near
    // its time, else to a spare when it's about to go.
    const held = pool.find((boat) => boat.docked && boat.previousClaim === sailing.departure);
    const canMake = (boat) => sailing.departure < now ?
      boat.docked && boat.dockedSince <= sailing.departure :
      boat.availableAt <= sailing.departure + SPARE_SECONDS;
    let chosen = held || pool.filter((boat) => boat.active && canMake(boat))
        .sort((first, second) => first.availableAt - second.availableAt ||
          (first.dockedSince ?? 0) - (second.dockedSince ?? 0))[0];
    if (!chosen && sailing.departure >= now && sailing.departure - now <= SPARE_SECONDS) {
      chosen = pool.filter((boat) => boat.docked && !boat.active)
          .sort((first, second) => first.dockedSince - second.dockedSince)[0];
    }
    if (!chosen) continue;
    if (chosen.docked) claims.set(chosen.vesselId, sailing.departure);
    pool.splice(pool.indexOf(chosen), 1);
  }
  return claims;
}

/**
 * WSDOT-shaped vessel records and daily schedules for every system, as of `now`.
 * @param {number} now - Epoch seconds.
 * @return {{vessels: Array, schedules: object}} Vessels (WSDOT vessellocations shape) and schedules by route
 *     (WSDOT schedule shape: TerminalCombos with Times).
 */
export function buildSystemData(now) {
  const vessels = [];
  const schedules = {};
  for (const [systemId, fleet] of Object.entries(systemFleets)) {
    const timetable = systemTimetables[systemId];
    const sailingDay = sailingDayOf(now, timetable.timeZone);
    const today = {};
    for (const routeId of routeIdsOf(systemId)) {
      today[routeId] = timetableCovers(timetable, sailingDay) ? sailingsOnDay(timetable, routeId, sailingDay) : [];
    }

    // Each boat's place: docked where, on which route, moving or not.
    const boats = [];
    // Boats reporting that aren't shown, and why (for the sailing audit).
    const hidden = [];
    for (const boat of fleet) {
      const position = withoutFinishedTrip(withFeedTrip(latestPositions[systemId]?.[boat.vesselId], boat.vesselId), today);
      const state = vesselState[boat.vesselId] ??= {};
      if (!position || now - position.time > STALE_SECONDS) {
        continue;
      }
      let terminal = dockedTerminal(systemId, state, position);
      // Docked at another terminal in one report (Mare Island to Vallejo, 0.6 km): it left the first on its
      // sailing, when it began moving there, so it's under way for this pass and docks at the next.
      if (terminal && state.docked && state.terminal && terminal !== state.terminal) {
        terminal = null;
        state.undockedSince = state.movingAtDockSince ?? state.undockedSince ?? position.time;
      } else if (terminal) {
        delete state.undockedSince;
      } else if (state.docked && state.terminal && !hasLeft(systemId, state, position)) {
        // Off the berth, but not yet clear of the dock: still docked until it is. Unless it has sat there,
        // with no trip, past the laid-up time: tied up nearby (Seaplane Lagoon's layup berth, 0.7 km off).
        state.undockedSince ??= position.time;
        if (position.tripId || position.time - state.undockedSince <= LAID_UP_SECONDS) terminal = state.terminal;
      }
      if ((position.speed ?? 0) > DOCK_SPEED_KNOTS) {
        state.lastMoved = position.time;
        if (state.docked) state.movingAtDockSince ??= position.time;
      } else {
        delete state.movingAtDockSince;
      }
      if (!terminal && !position.tripId && (position.speed ?? 0) <= DOCK_SPEED_KNOTS &&
        (!state.lastMoved || position.time - state.lastMoved > LAID_UP_SECONDS)) {
        hidden.push({boat, position, reason: 'laid up'});
        // Off its dock: moving from here (to the dock) isn't leaving it on a sailing.
        Object.assign(state, {docked: false, claim: null, sailing: null, leftAt: null, undockedSince: undefined});
        continue;
      }
      // The trip it reports, else the one the trip updates name it for next, also decides its route at a dock
      // several routes share (Pier 50).
      const routeId = routeFor(systemId, boat, state,
          {...position, tripId: position.tripId || nextFeedTripId(systemId, boat.vesselId, position, now)}, terminal, today);
      if (!routeId) {
        hidden.push({boat, position, reason: 'off its routes'});
        continue;
      }
      if (terminal) {
        if (!state.docked || state.terminal !== terminal) {
          state.dockedSince = position.time;
        }
        state.docked = true;
        state.terminal = terminal;
        state.leftAt = null;
      } else if (state.docked) {
        // Just left: on the sailing it was waiting for, if it left near that sailing's time. It left at its
        // first report off the berth.
        const leftAt = state.undockedSince ?? position.time;
        delete state.undockedSince;
        state.docked = false;
        state.leftAt = leftAt;
        // Leaving is the evidence: a boat without a sailing (a spare brought in, or one another boat
        // was expected to make) is on the latest sailing due from here (it's running late), else the
        // next one if it's leaving a little early.
        const key = takenKey(routeId, state.terminal, sailingDay);
        const open = today[routeId].filter((candidate) => candidate.from === state.terminal &&
          !takenSailings[key]?.has(candidate.departure));
        // A sailing already due wins over a later claim (it left now, so it's on the one due).
        const due = open.filter((candidate) => candidate.departure <= leftAt + EARLY_LEAVE_SECONDS &&
          candidate.departure >= leftAt - LATE_SECONDS).pop()?.departure ?? null;
        const nextOpen = open.find((candidate) => candidate.departure > leftAt &&
          candidate.departure <= leftAt + SAILING_EARLY_SECONDS)?.departure ?? null;
        // With the due sailing taken, the nearer of it and the next: a boat leaving 6 minutes after a sailing
        // is on it, not on the one 24 minutes ahead, or one wrong sailing shifts every later departure here
        // (St. George, 2 December 2026: from a berth move's 14:00 until the sailing day ended).
        const dueTaken = due ? null : today[routeId].filter((candidate) => candidate.from === state.terminal &&
          candidate.departure <= leftAt + EARLY_LEAVE_SECONDS && candidate.departure >= leftAt - SAILING_EARLY_SECONDS)
            .pop()?.departure ?? null;
        const next = dueTaken && (!nextOpen || leftAt - dueTaken <= nextOpen - leftAt) ? dueTaken : nextOpen;
        const claimIsDue = state.claim && state.claim <= leftAt + EARLY_LEAVE_SECONDS &&
          leftAt <= state.claim + SAILING_LATE_SECONDS;
        // The trip it reports, else the one the trip updates name it for (Kitsap's feeds), settles it.
        const tripId = position.tripId || nextFeedTripId(systemId, boat.vesselId, position, now);
        const tripDeparture = tripId ? today[routeId].find((sailing) => sailing.tripId === tripId &&
          sailing.from === state.terminal)?.departure ?? null : null;
        state.sailing = tripDeparture ?? (claimIsDue ? state.claim : due) ?? next;
        state.claim = null;
        if (state.sailing) {
          const key = takenKey(routeId, state.terminal, sailingDayOf(state.sailing, timetable.timeZone));
          (takenSailings[key] ??= new Set()).add(state.sailing);
        }
      } else if (state.leftAt &&
        position.time - state.leftAt > MISSED_CROSSINGS * systemRoutes[routeId].defaultCrossingSeconds) {
        // It docked and left again between reports: from the terminal it's heading away from, on the sailing
        // due there (the latest within a crossing of now), else none.
        const from = departedTerminalByHeading(routeId, position);
        const crossing = systemRoutes[routeId].defaultCrossingSeconds;
        const key = takenKey(routeId, from, sailingDay);
        const due = today[routeId].filter((candidate) => candidate.from === from && !takenSailings[key]?.has(candidate.departure) &&
          candidate.departure <= position.time && candidate.departure >= position.time - crossing).pop()?.departure ?? null;
        state.terminal = from;
        state.sailing = due;
        state.leftAt = due ?? position.time;
        if (due) (takenSailings[key] ??= new Set()).add(due);
      } else if (!state.terminal || !systemRoutes[routeId].terminals.includes(state.terminal)) {
        state.terminal = departedTerminalByHeading(routeId, position);
        state.sailing = null;
      }
      state.route = routeId;
      boats.push({boat, position, state, routeId, unlisted: operatorInService[boat.vesselId] === false});
    }

    // Sailings for the boats at each terminal.
    for (const routeId of routeIdsOf(systemId)) {
      for (const terminal of systemRoutes[routeId].terminals) {
        const taken = takenSailings[takenKey(routeId, terminal, sailingDay)] || new Set();
        const upcoming = today[routeId].filter((sailing) => sailing.from === terminal &&
          sailing.departure >= now - LATE_SECONDS && !taken.has(sailing.departure));
        const candidates = boats.filter((entry) => entry.routeId === routeId).flatMap(({boat, state, position, unlisted}) => {
          // An unlisted boat counts as running only while it carries sailings; otherwise it's a spare.
          const active = unlisted ? carriesSailings(state, now) :
            Boolean(state.lastMoved) && now - state.lastMoved < ACTIVE_SECONDS;
          if (state.docked && state.terminal === terminal) {
            // The trip it reports, else the one the trip updates name it for next.
            const tripId = position.tripId || nextFeedTripId(systemId, boat.vesselId, position, now);
            // Tied up: its feed gives running boats their trip, and this one has none (a spare).
            if (position.reportsTrips && !tripId) return [];
            const tripSailing = tripId ? today[routeId].find((sailing) => sailing.tripId === tripId &&
              sailing.from === terminal)?.departure ?? null : null;
            return [{vesselId: boat.vesselId, docked: true, active, dockedSince: state.dockedSince, tripSailing,
              previousClaim: state.claim, availableAt: Math.max(now, state.dockedSince + TURNAROUND_SECONDS)}];
          }
          if (!state.docked && state.terminal === otherTerminal(routeId, terminal) && !(unlisted && !state.sailing)) {
            const crossing = systemRoutes[routeId].defaultCrossingSeconds;
            return [{vesselId: boat.vesselId, docked: false, active: true,
              availableAt: Math.max(now, (state.leftAt || position.time) + crossing) + TURNAROUND_SECONDS}];
          }
          return [];
        });
        const claims = claimSailings(upcoming, candidates, now);
        for (const entry of boats) {
          if (entry.routeId === routeId && entry.state.docked && entry.state.terminal === terminal) {
            entry.state.claim = claims.get(entry.boat.vesselId) ?? null;
            entry.spare = !candidates.find((candidate) => candidate.vesselId === entry.boat.vesselId)?.active &&
              !claims.has(entry.boat.vesselId);
          }
        }
      }
    }

    // Out of service, by its operator, and carrying no sailing: left out (laid up, or moving between docks).
    const shown = boats.filter(({state, unlisted}) => !unlisted || carriesSailings(state, now));
    hidden.push(...boats.filter((entry) => !shown.includes(entry))
        .map(({boat, position}) => ({boat, position, reason: 'listed out of service by its operator'})));
    for (const {boat, position, state, routeId, spare} of shown) {
      const departing = systemTerminals[state.terminal];
      const arriving = systemTerminals[otherTerminal(routeId, state.terminal)];
      const scheduled = state.docked ? state.claim : state.sailing;
      const [latitude, longitude] = state.docked ? [position.lat, position.lon] :
        deadReckoned(routeId, state.terminal, position, now);
      vessels.push({
        VesselID: boat.vesselId,
        VesselName: boat.name,
        Mmsi: boat.mmsi,
        DepartingTerminalID: departing.TerminalID,
        DepartingTerminalName: departing.TerminalName,
        DepartingTerminalAbbrev: departing.TerminalAbbrev,
        ArrivingTerminalID: arriving.TerminalID,
        ArrivingTerminalName: arriving.TerminalName,
        ArrivingTerminalAbbrev: arriving.TerminalAbbrev,
        Latitude: latitude,
        Longitude: longitude,
        Speed: position.speed ?? 0,
        Heading: position.heading ?? 0,
        InService: true,
        AtDock: Boolean(state.docked),
        LeftDock: state.docked ? null : wsdotDate(state.leftAt),
        // The operator's predicted arrival (Kitsap's trip updates), for the trip it's on.
        Eta: state.docked ? null : wsdotDate(predictedArrival(systemId, boat.vesselId, position, arriving.TerminalAbbrev, now)),
        ScheduledDeparture: wsdotDate(scheduled),
        OpRouteAbbrev: [routeId],
        VesselPositionNum: boat.slot,
        TimeStamp: wsdotDate(position.time),
        VesselWatchShutFlag: spare ? '1' : '0',
        VesselWatchShutMsg: spare ? 'Vessel out of service' : '',
      });
    }

    // Each boat's run for the day (its GTFS block): the block of the sailing it's on or waiting for. Every
    // sailing of that block then carries the boat's position, so the app weaves its schedule strings as the
    // boat runs them (as WSF's schedule names the boat per sailing). Blocks no boat is seen on stay unnamed.
    const dayKey = `${systemId}|${sailingDay}`;
    for (const key of Object.keys(blockBoats)) {
      if (key.startsWith(`${systemId}|`) && key !== dayKey) delete blockBoats[key];
    }
    const blocks = blockBoats[dayKey] ??= {};
    for (const {boat, position, state, routeId} of shown) {
      const departure = state.docked ? state.claim : state.sailing;
      const sailing = (position.tripId && today[routeId].find((candidate) => candidate.tripId === position.tripId &&
        candidate.from === state.terminal)) ||
        (departure && today[routeId].find((candidate) => candidate.departure === departure &&
          candidate.from === state.terminal));
      if (!sailing?.block) continue;
      for (const [block, owner] of Object.entries(blocks)) {
        if (owner.vesselId === boat.vesselId) delete blocks[block];
      }
      blocks[sailing.block] = {vesselId: boat.vesselId, slot: boat.slot};
    }
    for (const [vehicleId, position] of Object.entries(unmatchedFeedBoats[systemId] || {})) {
      if (now - position.time > STALE_SECONDS) {
        delete unmatchedFeedBoats[systemId][vehicleId];
      } else {
        hidden.push({boat: {name: vehicleId}, position, reason: `"${vehicleId}" in the feed, not in the fleet`});
      }
    }
    observeSystem(systemId, now, {
      sailingDay,
      today,
      shown,
      hidden,
      positions: Object.values(latestPositions[systemId] || {}),
      alerted: routeIdsOf(systemId).filter((routeId) => systemMessages[systemId] ||
        feedAlerts[systemId]?.[routeId]?.length || changesOn(routeId, sailingDay).length),
    });
    for (const routeId of routeIdsOf(systemId)) {
      // Cancelled sailings are listed as cancelled; no boat is given one.
      const cancelled = timetableCovers(timetable, sailingDay) ? cancelledOnDay(timetable, routeId, sailingDay) : [];
      schedules[routeId] = {TerminalCombos: systemRoutes[routeId].terminals.map((from) => ({
        DepartingTerminalID: systemTerminals[from].TerminalID,
        ArrivingTerminalID: systemTerminals[otherTerminal(routeId, from)].TerminalID,
        Times: today[routeId].filter((sailing) => sailing.from === from).map((sailing) => ({
          DepartingTime: wsdotDate(sailing.departure),
          VesselPositionNum: (sailing.block && blocks[sailing.block]?.slot) || null,
        })).concat(cancelled.filter((sailing) => sailing.from === from).map((sailing) => ({
          DepartingTime: wsdotDate(sailing.departure),
          VesselPositionNum: null,
          IsCancelled: true,
        }))),
      }))};
    }
  }
  return {vessels, schedules};
}

/**
 * Where a boat underway is now, from its last report: moved along the route at its reported speed for the
 * time since (AIS reports in New York harbour can be minutes apart). It stops short of the far dock
 * (DEAD_RECKONING_LIMIT of the route), so only a real report docks it.
 * @param {string} routeId - Route.
 * @param {string} fromTerminal - The terminal it left.
 * @param {object} position - Its last report.
 * @param {number} now - Epoch seconds.
 * @return {Array<number>} [lat, lon].
 */
export function deadReckoned(routeId, fromTerminal, position, now) {
  const elapsed = now - position.time;
  const knots = position.speed ?? 0;
  const pathPoints = systemRoutes[routeId].terminals[0] === fromTerminal ?
    systemRoutes[routeId].path : [...systemRoutes[routeId].path].reverse();
  if (elapsed < DEAD_RECKONING_MIN_SECONDS || knots <= DOCK_SPEED_KNOTS || pathPoints.length < 2) {
    return [position.lat, position.lon];
  }
  const legs = pathPoints.slice(1).map((point, index) => distanceKm(pathPoints[index], point));
  const total = legs.reduce((sum, leg) => sum + leg, 0);
  // Where the report lies along the path (nearest point), in km from the start.
  let along = 0;
  let best = Infinity;
  let start = 0;
  for (let index = 0; index < legs.length; index++) {
    const [a, b] = [pathPoints[index], pathPoints[index + 1]];
    for (let step = 0; step <= 20; step++) {
      const t = step / 20;
      const km = distanceKm([position.lat, position.lon], [a[0] + ((b[0] - a[0]) * t), a[1] + ((b[1] - a[1]) * t)]);
      if (km < best) {
        best = km;
        along = start + (legs[index] * t);
      }
    }
    start += legs[index];
  }
  const target = Math.min(along + (knots * 1.852 * elapsed / 3600), total * DEAD_RECKONING_LIMIT);
  if (target <= along) return [position.lat, position.lon];
  let remaining = target;
  for (let index = 0; index < legs.length; index++) {
    if (remaining <= legs[index] || index === legs.length - 1) {
      const t = legs[index] ? Math.min(remaining / legs[index], 1) : 0;
      const [a, b] = [pathPoints[index], pathPoints[index + 1]];
      return [a[0] + ((b[0] - a[0]) * t), a[1] + ((b[1] - a[1]) * t)];
    }
    remaining -= legs[index];
  }
  return [position.lat, position.lon];
}

/**
 * A system's alerts from a GTFS-realtime feed.
 * @param {string} systemId - System.
 * @param {object} byRoute - Route ID -> [{title, text}] (GtfsRealtime.activeAlertsByRoute).
 */
export function updateFeedAlerts(systemId, byRoute) {
  feedAlerts[systemId] = byRoute;
}

/**
 * Add each port's PortScheduleRuns: today's and tomorrow's sailings from it, as [departure, run] (see
 * runsOnDay). The app draws its schedule paths from these, so they need only the timetable. Which boat makes
 * a sailing (VesselPosition) is separate, and known only once one is seen. Cancelled sailings have no run:
 * they're in PortCancelledDepartures, for both days.
 * @param {object} ferryTempoData - Processed route data.
 * @param {number} now - Epoch seconds.
 */
export function applyScheduleRuns(ferryTempoData, now) {
  for (const [systemId, timetable] of Object.entries(systemTimetables)) {
    const routeIds = routeIdsOf(systemId);
    const today = sailingDayOf(now, timetable.timeZone);
    const days = [today, addDays(today, 1)].filter((day) => timetableCovers(timetable, day))
        // Runs are numbered within a day: the next day's follow on, so a number is one run.
        .map((day, index) => [runsOnDay(timetable, routeIds, day), index * 1000, day]);
    for (const routeId of routeIds) {
      for (const portData of Object.values(ferryTempoData[routeId]?.portData || {})) {
        portData.PortScheduleRuns = days.flatMap(([runs, offset]) => runs[routeId]
            .filter((sailing) => systemTerminals[sailing.from].TerminalID === portData.TerminalID)
            .map((sailing) => [sailing.departure, offset + sailing.run]));
        portData.PortCancelledDepartures = days.flatMap(([, , day]) => cancelledOnDay(timetable, routeId, day))
            .filter((sailing) => systemTerminals[sailing.from].TerminalID === portData.TerminalID)
            .map((sailing) => sailing.departure);
      }
    }
  }
}

/**
 * Add each system's alerts to its routes (after processFerryData): the operator's message on every route,
 * feed alerts on the routes they name, and service changes in effect (ServiceChanges.js).
 * @param {object} ferryTempoData - Processed route data.
 */
export function applySystemAlerts(ferryTempoData, now = Date.now() / 1000) {
  for (const systemId of Object.keys(systemFleets)) {
    const routeIds = routeIdsOf(systemId);
    const today = sailingDayOf(now, systemTimetables[systemId].timeZone);
    for (const routeId of routeIds) {
      const routeData = ferryTempoData[routeId];
      if (!routeData) continue;
      const alerts = changesOn(routeId, today)
          .filter((change) => !change.feedVersion ||
            change.feedVersion === timetableOn(systemTimetables[systemId], today).feedVersion)
          .map((change) => ({Title: change.title, Text: `${change.text} (${change.source.name})`, Source: 'ServiceChange',
            AffectedRouteIDs: [routeId], RouteAlertFlag: true}));
      const message = systemMessages[systemId];
      if (message?.text) {
        alerts.push({Title: message.title || message.text, Text: message.text, Source: 'OperatorMessage',
          AffectedRouteIDs: routeIds, RouteAlertFlag: true});
      }
      for (const alert of feedAlerts[systemId]?.[routeId] || []) {
        alerts.push({Title: alert.title, Text: alert.text, Source: 'ServiceAlert',
          AffectedRouteIDs: [routeId], RouteAlertFlag: true});
      }
      routeData.RouteAlerts = [...(routeData.RouteAlerts || []), ...alerts];
    }
  }
}

function timeDisplay(epochSeconds, timeZone) {
  const seconds = localParts(epochSeconds, timeZone).seconds;
  return `${String(Math.floor(seconds / 3600)).padStart(2, '0')}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}`;
}

const REFERENCE_DAYS = 28;
// How far ahead the app has exact departures (it keeps them, for when it's offline).
const DATED_DAYS = 14;

/**
 * A usual sailing day whose weekday passes `test`: of those ahead (4 weeks) with sailings, the first with the
 * commonest times, so a holiday's schedule doesn't stand for the rest. Days of the timetable in use come
 * first, then those of one waiting.
 */
function usualDay(timetable, routeId, from, test) {
  const days = Array.from({length: REFERENCE_DAYS}, (_, offset) => addDays(from, offset)).filter((day) => {
    const weekday = (new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7;
    return test(weekday) && timetableCovers(timetable, day) && sailingsOnDay(timetable, routeId, day).length > 0;
  });
  const last = lastDateOn(timetable, from);
  const inUse = days.filter((day) => day <= last);
  const byTimes = new Map();
  for (const day of inUse.length ? inUse : days) {
    const start = gtfsInstant(day, 0, timetable.timeZone);
    const times = sailingsOnDay(timetable, routeId, day)
        .map((sailing) => `${sailing.from} ${sailing.departure - start}`).join();
    byTimes.set(times, [...(byTimes.get(times) || []), day]);
  }
  // A stable sort: the earliest wins a tie.
  return [...byTimes.values()].sort((first, second) => second.length - first.length)[0]?.[0] ?? null;
}

/**
 * A route's reference schedule in the shape /api/v1/route/:id/reference-schedule serves for WSF: a weekday
 * and a weekend timetable per direction ("Daily" when they're the same), from a usual such day. Those are only
 * typical, so DatedDepartures gives each port's exact departures for the next 14 sailing days, by terminal:
 * a day without any has no sailings (or no published timetable). The app shows days from it. WSF has none.
 * @param {string} routeId - System route.
 * @param {number} now - Epoch seconds.
 * @return {object|null} The schedule, or null for a WSF route.
 */
export function buildSystemReferenceSchedule(routeId, now) {
  const route = systemRoutes[routeId];
  if (!route) return null;
  const timetable = systemTimetables[route.system];
  const today = sailingDayOf(now, timetable.timeZone);
  const weekday = usualDay(timetable, routeId, today, (day) => day < 5);
  const weekend = usualDay(timetable, routeId, today, (day) => day === 5) ||
    usualDay(timetable, routeId, today, (day) => day === 6);
  const dated = Array.from({length: DATED_DAYS}, (_, offset) => addDays(today, offset))
      .filter((day) => timetableCovers(timetable, day))
      .flatMap((day) => sailingsOnDay(timetable, routeId, day));
  const times = (day, from) => day ?
    sailingsOnDay(timetable, routeId, day).filter((sailing) => sailing.from === from)
        .map((sailing) => timeDisplay(sailing.departure, timetable.timeZone)) :
    [];
  // Through the day before any waiting timetable starts: the app keeps a schedule until then.
  const inUse = timetableOn(timetable, today);
  const range = [{
    DateFrom: Date.parse(`${inUse.validFrom}T12:00:00Z`) / 1000,
    DateThru: Date.parse(`${lastDateOn(timetable, today)}T12:00:00Z`) / 1000,
  }];
  const group = (from, dayOp, list) => ({
    SailingDescription: `Leave ${systemTerminals[from].label}`,
    DayOpDescription: dayOp,
    ActiveDateRanges: range,
    Journs: list.map((time) => ({
      VesselPositionNum: null,
      TerminalTimes: [{TimeDisplay: time, Annotations: []}],
    })),
  });
  const groups = route.terminals.flatMap((from) => {
    const weekdayTimes = times(weekday, from);
    const weekendTimes = times(weekend, from);
    if (weekdayTimes.length && weekdayTimes.join() === weekendTimes.join()) {
      return [group(from, 'Daily', weekdayTimes)];
    }
    return [
      ...(weekdayTimes.length ? [group(from, 'Weekdays', weekdayTimes)] : []),
      ...(weekendTimes.length ? [group(from, 'Saturday, Sunday & Holidays', weekendTimes)] : []),
    ];
  });
  return {
    routeId,
    Description: route.routeName,
    Source: inUse.source,
    FeedVersion: inUse.feedVersion,
    SailingGroups: groups,
    Fares: faresFor(routeId, inUse),
    DatedDepartures: Object.fromEntries(route.terminals.map((from) => [
      from,
      dated.filter((sailing) => sailing.from === from).map((sailing) => sailing.departure),
    ])),
  };
}

/**
 * A boat's raw positions over the last hours, oldest first, for /debug/positions: replay a morning through
 * buildSystemData to diagnose it (the add-ferry-system skill's troubleshooting.md).
 * @param {string} systemId - System.
 * @param {string} name - Boat name (any case).
 * @return {object|null} {system, name, vesselId, positions} or null.
 */
export function getPositionHistory(systemId, name) {
  const boat = (systemFleets[systemId] || []).find((candidate) => candidate.name.toLowerCase() === String(name).toLowerCase());
  return boat ? {system: systemId, name: boat.name, vesselId: boat.vesselId,
    positions: positionHistory[`${systemId}|${boat.vesselId}`] || []} : null;
}

/** When a system's boats last reported (epoch seconds), or 0. */
export function latestReportTime(systemId) {
  return Math.max(0, ...Object.values(latestPositions[systemId] || {}).map((position) => position.time || 0));
}

function timetableDebug({feedVersion, validFrom, validThru, startsOn, previous}) {
  return {feedVersion, validFrom, validThru, startsOn, ...(previous && {previous: timetableDebug(previous)})};
}

/**
 * What the systems know now, for /debug/systems: each boat's latest position (its source and age) and
 * state, and each timetable's feed and dates.
 * @param {number} now - Epoch seconds.
 * @return {object} Debug summary.
 */
export function getSystemDebug(now) {
  return Object.fromEntries(Object.entries(systemFleets).map(([systemId, fleet]) => [systemId, {
    timetable: timetableDebug(systemTimetables[systemId]),
    message: systemMessages[systemId] || null,
    feedAlerts: feedAlerts[systemId] || {},
    unmatchedFeedBoats: Object.values(unmatchedFeedBoats[systemId] || {})
        .map((position) => ({...position, ageSeconds: now - position.time})),
    boats: fleet.map((boat) => {
      const position = latestPositions[systemId]?.[boat.vesselId];
      return {
        name: boat.name,
        mmsi: boat.mmsi,
        position: position ? {...position, ageSeconds: now - position.time} : null,
        operatorInService: operatorInService[boat.vesselId] ?? null,
        feedTrips: feedTripsOf(systemId, boat.vesselId, now),
        state: vesselState[boat.vesselId] || null,
      };
    }),
  }]));
}

/**
 * Each boat's place and the sailings already gone, for StatePersistence: a restart that forgot them
 * reopened sailings already made, and the next departure was logged against one (Pier 50's 06:45,
 * 2026-11-30).
 * @param {object} options - withHistory: each boat's raw positions too.
 * @return {object} {vesselState, takenSailings}, and positionHistory if asked.
 */
export function exportSystemState({withHistory = false} = {}) {
  return {
    // Raw positions, so a deploy doesn't wipe what /debug/positions replays a problem from.
    ...(withHistory ? {positionHistory} : {}),
    vesselState,
    blockBoats,
    takenSailings: Object.fromEntries(Object.entries(takenSailings).map(([key, set]) => [key, [...set]])),
    audit: exportAudit(),
  };
}

/** Restore exportSystemState's output. */
export function importSystemState(state) {
  Object.assign(positionHistory, state?.positionHistory || {});
  Object.assign(vesselState, state?.vesselState || {});
  Object.assign(blockBoats, state?.blockBoats || {});
  importAudit(state?.audit);
  for (const [key, departures] of Object.entries(state?.takenSailings || {})) {
    takenSailings[key] = new Set(departures);
  }
}

/** Forget all live state (tests). */
export function resetSystemState() {
  for (const store of [latestPositions, positionHistory, tripFeeds, feedTrips, blockBoats, operatorInService, vesselState, takenSailings, systemMessages, feedAlerts,
    unmatchedFeedBoats]) {
    for (const key of Object.keys(store)) delete store[key];
  }
  resetAudit();
}
