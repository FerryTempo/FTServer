/**
 * WrongWayLog.js
 * ==============
 * For investigation only: WSF boats moving away from the destination we show for them. It reads our
 * processed data and changes nothing; /debug/wrong-way lists it.
 *
 * On 31 December 2026 WSF kept the Tacoma on its 4:45 PM to Bainbridge while it crossed back to Seattle, so
 * we showed it arriving in Bainbridge until it docked in Seattle. This records each boat the movement check
 * would have corrected, where it really docked, and the wrong destinations the check missed, to judge it by
 * before anything is corrected.
 */
import fs from 'fs';
import path from 'path';
import routeFTData from '../data/RouteFTData.js';
import routePositionData from '../data/RoutePositionData.js';
import {isWsfRoute} from '../data/systems/SystemRoutes.js';
import {routeLengthKm} from './ArrivalEstimate.js';
import {calculateDistance, getProgress} from './Utils.js';

export const DEFAULT_ENTRY_LIMIT = 500;
const FILE_NAME = 'wrong-way-log.json';
const TRIANGLE_ROUTES = new Set(['f-v', 'f-s', 's-v']);

// The check: this far back along the route from the farthest point reached, for this long and over this many
// newer positions, at speed, with the bow pointing the way it has moved.
const BACK_KM = 0.5;
const BACK_SECONDS = 60;
const BACK_POSITIONS = 3;
const MIN_SPEED_KNOTS = 6;
const MAX_HEADING_DIFFERENCE = 60;
// A boat that got this far had probably made its stop; short of it, it turned back.
const REACHED_PROGRESS = 0.9;
// Docking counts as a crossing only after getting this far (AtDock flickers at the dock).
const MIN_CROSSING_PROGRESS = 0.3;
const DOCK_RADIUS_KM = 1;

const round = (value) => Math.round(value * 1000) / 1000;

function bearing([fromLatitude, fromLongitude], [toLatitude, toLongitude]) {
  const east = (toLongitude - fromLongitude) * Math.cos(fromLatitude * Math.PI / 180);
  return Math.atan2(east, toLatitude - fromLatitude) * 180 / Math.PI;
}

const angleBetween = (first, second) => Math.abs(((first - second) % 360 + 540) % 360 - 180);

// WSF's terminals, at the ends of the routes' lines (drawn portWN to portES).
const terminals = Object.keys(routePositionData)
    .filter((route) => isWsfRoute(route) && routeFTData[route])
    .flatMap((route) => [
      {abbrev: routeFTData[route].portData.portWN.TerminalAbbrev, position: routePositionData[route][0]},
      {abbrev: routeFTData[route].portData.portES.TerminalAbbrev, position: routePositionData[route].at(-1)},
    ]);

// Where a boat docked, by its position: WSF's terminal is what's in question, and can change a report late.
function terminalAt(position) {
  const [nearest] = terminals.map(({abbrev, position: end}) => ({abbrev, km: calculateDistance(position, end)}))
      .sort((first, second) => first.km - second.km);
  return nearest?.km <= DOCK_RADIUS_KM ? nearest.abbrev : null;
}

export default class WrongWayLog {
  /**
   * @param {object} options
   * @param {string|undefined} options.directory - Where to keep the log across deploys; memory only when empty.
   * @param {number} options.limit - How many entries to keep (oldest are dropped first).
   * @param {object|null} options.logger - For failures.
   */
  constructor({directory = process.env.STATE_DIR, limit = DEFAULT_ENTRY_LIMIT, logger = null} = {}) {
    this.filePath = directory ? path.join(directory, FILE_NAME) : null;
    this.limit = limit;
    this.logger = logger;
    this.entries = []; // Oldest first.
    this.crossings = 0; // Crossings watched until they docked: what the entries are out of.
    this.since = null;
    this.legs = {}; // By boat: the crossing it's on.
    this.load();
  }

  /**
   * Check every WSF boat in one processed snapshot. Never throws: this must not break the polling loop.
   * @param {object} ferryTempoData - Our data, by route.
   * @param {number} now - Epoch seconds.
   */
  record(ferryTempoData, now) {
    try {
      this.since ??= now;
      let changed = false;
      for (const route in ferryTempoData) {
        if (!isWsfRoute(route) || !routePositionData[route]) continue;
        for (const boat of Object.values(ferryTempoData[route]?.boatData || {})) {
          if (boat?.VesselName && this.recordBoat(route, boat, now)) changed = true;
        }
      }
      if (changed) this.save();
    } catch (error) {
      this.logger?.error(`Wrong-way log failed: ${error.message}`);
    }
  }

  /**
   * @param {string} route - Route abbreviation.
   * @param {object} boat - One boat of its boatData.
   * @param {number} now - Epoch seconds.
   * @return {boolean} Whether there is something to save.
   */
  recordBoat(route, boat, now) {
    let leg = this.legs[boat.VesselName];
    if (!boat.OnDuty || !boat.Latitude || !boat.Longitude) return false;
    const position = [boat.Latitude, boat.Longitude];

    if (boat.AtDock) {
      delete this.legs[boat.VesselName];
      return leg ? this.recordDocking(leg, position, now) : false;
    }

    const from = boat.DepartingTerminalAbbrev;
    const to = boat.ArrivingTerminalAbbrev;
    if (!from || !to) return false; // No destination shown, so none to check.
    let changed = false;
    if (leg && (leg.from !== from || leg.to !== to)) {
      // The destination we show changed underway.
      if (leg.entry) {
        Object.assign(leg.entry, {changedTo: to, changedAt: now});
        changed = true;
      }
      leg = null;
    }
    if (leg && !(boat.PositionUpdated > leg.updated)) return changed; // No new position.

    const line = boat.Direction === 'WN' ? routePositionData[route].toReversed() : routePositionData[route];
    const progress = getProgress(line, position);
    if (!leg) {
      leg = this.legs[boat.VesselName] = {
        route, from, to, vessel: boat.VesselName, scheduled: boat.ScheduledDeparture || null,
        leftDock: null, startProgress: progress, farthest: -1, entry: null,
      };
    }
    leg.updated = boat.PositionUpdated;
    leg.leftDock = boat.LeftDock || boat.ObservedLeftDock || leg.leftDock;
    if (progress > leg.farthest) {
      Object.assign(leg, {farthest: progress, farthestAt: boat.PositionUpdated, farthestPosition: position, behind: 0});
      return changed;
    }
    leg.behind++;
    const backKm = (leg.farthest - progress) * routeLengthKm(route, line);
    if (leg.entry || backKm < BACK_KM || boat.PositionUpdated - leg.farthestAt < BACK_SECONDS ||
        leg.behind < BACK_POSITIONS || !(boat.Speed >= MIN_SPEED_KNOTS) || !Number.isFinite(boat.Heading) ||
        angleBetween(boat.Heading, bearing(leg.farthestPosition, position)) > MAX_HEADING_DIFFERENCE) {
      return changed;
    }
    leg.entry = this.addEntry(leg, {
      caughtAt: now, progress: round(progress), speed: boat.Speed, heading: boat.Heading, eta: boat.EstimatedETA,
    });
    return true;
  }

  /**
   * A watched crossing docked: what the check said against where the boat is.
   * @param {object} leg - The crossing.
   * @param {number[]} position - Where it docked.
   * @param {number} now - Epoch seconds.
   * @return {boolean} Whether there is something to save.
   */
  recordDocking(leg, position, now) {
    if (!leg.entry && leg.farthest < MIN_CROSSING_PROGRESS) return false;
    this.crossings++;
    const dockedAt = terminalAt(position);
    if (!leg.entry && dockedAt && dockedAt !== leg.to) leg.entry = this.addEntry(leg, {caughtAt: null});
    if (leg.entry) Object.assign(leg.entry, {docked: dockedAt, dockedAt: now});
    return true;
  }

  addEntry(leg, details) {
    const entry = {
      vessel: leg.vessel,
      route: leg.route,
      triangle: TRIANGLE_ROUTES.has(leg.route),
      from: leg.from,
      to: leg.to, // The destination we showed.
      scheduled: leg.scheduled,
      leftDock: leg.leftDock,
      startProgress: round(leg.startProgress), // Well above 0: first seen mid-crossing (a restart).
      farthest: round(leg.farthest),
      farthestAt: leg.farthestAt,
      reachedPort: leg.farthest >= REACHED_PROGRESS,
      ...details,
      // Later: the destination we showed changing underway, and where the boat docked.
      changedTo: null,
      changedAt: null,
      docked: null,
      dockedAt: null,
    };
    this.entries.push(entry);
    if (this.entries.length > this.limit) this.entries.shift();
    return entry;
  }

  /**
   * @return {object} {since, crossings, entries}, newest entry first, each with a result: 'right' (caught, and
   *   it didn't dock where we showed), 'falseAlarm' (caught, but it did), 'missed' (docked elsewhere, not
   *   caught) or 'open' (not docked yet, or where isn't known).
   */
  list() {
    const result = (entry) => {
      if (!entry.docked) return 'open';
      if (!entry.caughtAt) return 'missed';
      return entry.docked === entry.to ? 'falseAlarm' : 'right';
    };
    return {
      since: this.since,
      crossings: this.crossings,
      entries: this.entries.map((entry) => ({result: result(entry), ...entry})).reverse(),
    };
  }

  /** Restore the log. A missing or unreadable file starts fresh. */
  load() {
    if (!this.filePath || !fs.existsSync(this.filePath)) return;
    try {
      const saved = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      if (!Array.isArray(saved?.entries)) return;
      this.entries = saved.entries.slice(-this.limit);
      this.crossings = saved.crossings || 0;
      this.since = saved.since || null;
    } catch (error) {
      this.logger?.error(`Reading the wrong-way log failed: ${error.message}`);
    }
  }

  /** Write the log (atomic: temporary file, then rename). */
  save() {
    if (!this.filePath) return;
    fs.mkdirSync(path.dirname(this.filePath), {recursive: true});
    fs.writeFileSync(`${this.filePath}.tmp`, JSON.stringify({
      since: this.since, crossings: this.crossings, entries: this.entries,
    }));
    fs.renameSync(`${this.filePath}.tmp`, this.filePath);
  }
}
