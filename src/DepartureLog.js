/**
 * DepartureLog.js
 * ===============
 * For investigation only: when each WSF departure reached us, so a late "departed" can be traced to WSF or
 * to this server. It reads the feed and our processed data and changes neither; /debug/departures lists it.
 *
 * On 25 December 2026 the Wenatchee's 3:00 PM from Bainbridge showed as departed about 2:20 after its
 * LeftDock, and nothing had recorded when WSF first said so.
 */
import fs from 'fs';
import path from 'path';
import {getEpochSecondsFromWSDOT} from './Utils.js';

export const DEFAULT_DEPARTURE_LIMIT = 1000;
const FILE_NAME = 'departure-log.json';

const difference = (later, earlier) => (later && earlier ? later - earlier : null);

export default class DepartureLog {
  /**
   * @param {object} options
   * @param {string|undefined} options.directory - Where to keep the log across deploys; memory only when empty.
   * @param {number} options.limit - How many departures to keep (oldest are dropped first).
   * @param {object|null} options.logger - For failures.
   */
  constructor({directory = process.env.STATE_DIR, limit = DEFAULT_DEPARTURE_LIMIT, logger = null} = {}) {
    this.filePath = directory ? path.join(directory, FILE_NAME) : null;
    this.limit = limit;
    this.logger = logger;
    this.departures = []; // Oldest first.
    this.vessels = {}; // By VesselID: its last docked report, and the departure being recorded.
    this.previousPoll = null;
    this.load();
  }

  /**
   * Note any departures in one poll. Never throws: this must not break the polling loop.
   * @param {object[]} vesselData - WSF's vessellocations response.
   * @param {object} ferryTempoData - What we made of it, by route.
   * @param {number} received - Epoch seconds when WSF's response arrived.
   */
  record(vesselData, ferryTempoData, received) {
    try {
      const shownUnderway = new Set(Object.values(ferryTempoData || {})
          .flatMap((route) => Object.values(route?.boatData || {}))
          .filter((boat) => boat?.AtDock === false)
          .map((boat) => boat.VesselName));
      let changed = false;
      for (const vessel of vesselData) {
        if (vessel.InService && this.recordVessel(vessel, shownUnderway, received)) changed = true;
      }
      this.previousPoll = received;
      if (changed) this.save();
    } catch (error) {
      this.logger?.error(`Departure log failed: ${error.message}`);
    }
  }

  /**
   * @param {object} vessel - One vessel from WSF.
   * @param {Set<string>} shownUnderway - The boats we report as off the dock.
   * @param {number} received - Epoch seconds.
   * @return {boolean} Whether a departure was added or updated.
   */
  recordVessel(vessel, shownUnderway, received) {
    const stamp = getEpochSecondsFromWSDOT(vessel.TimeStamp) || null;
    const leftDock = getEpochSecondsFromWSDOT(vessel.LeftDock) || null;
    const state = this.vessels[vessel.VesselID] ??= {docked: null, departure: null};

    if (vessel.AtDock && !leftDock) {
      if (state.docked?.stamp !== stamp) state.docked = {stamp, received};
      state.departure = null;
      return false;
    }

    let changed = false;
    if (!state.departure) {
      // First seen underway (a restart mid-crossing): when it was first reported is unknown.
      if (!state.docked) return false;
      state.departure = {
        vessel: vessel.VesselName,
        from: vessel.DepartingTerminalAbbrev,
        to: vessel.ArrivingTerminalAbbrev,
        scheduled: getEpochSecondsFromWSDOT(vessel.ScheduledDeparture) || null,
        // The last report with it docked, and our last successful poll before the change.
        lastDockedStamp: state.docked.stamp,
        lastDockedReceived: state.docked.received,
        previousPoll: this.previousPoll,
        // WSF's first AtDock false, and its first LeftDock: WSF's own time for the report, and ours.
        undockedStamp: null,
        undockedReceived: null,
        leftDock: null,
        leftDockStamp: null,
        leftDockReceived: null,
        // LeftDock now, if WSF changed it later.
        leftDockRevised: null,
        // When our own data first had the boat off the dock.
        shownDeparted: null,
      };
      state.docked = null;
      this.departures.push(state.departure);
      if (this.departures.length > this.limit) this.departures.shift();
      changed = true;
    }

    const departure = state.departure;
    if (!vessel.AtDock && !departure.undockedReceived) {
      Object.assign(departure, {undockedStamp: stamp, undockedReceived: received});
      changed = true;
    }
    if (leftDock && !departure.leftDockReceived) {
      Object.assign(departure, {leftDock, leftDockStamp: stamp, leftDockReceived: received});
      changed = true;
    } else if (leftDock && leftDock !== (departure.leftDockRevised ?? departure.leftDock)) {
      departure.leftDockRevised = leftDock;
      changed = true;
    }
    if (!departure.shownDeparted && shownUnderway.has(vessel.VesselName)) {
      departure.shownDeparted = received;
      changed = true;
    }
    return changed;
  }

  /** @return {object[]} The departures, newest first, each with where its time went, in seconds. */
  list() {
    return this.departures.map((departure) => ({
      ...departure,
      seconds: {
        // LeftDock to our data showing it: the whole delay before the app.
        total: difference(departure.shownDeparted, departure.leftDock),
        // WSF's: how long it went without a report, and how old its report was when we got it.
        betweenWsfReports: difference(departure.undockedStamp, departure.lastDockedStamp),
        wsfReportAge: difference(departure.undockedReceived, departure.undockedStamp),
        // Ours: how long since our last successful poll, and how long we held the boat at the dock.
        betweenPolls: difference(departure.undockedReceived, departure.previousPoll),
        held: difference(departure.shownDeparted, departure.undockedReceived),
      },
    })).reverse();
  }

  /** Restore the log. A missing or unreadable file starts fresh. */
  load() {
    if (!this.filePath || !fs.existsSync(this.filePath)) return;
    try {
      const saved = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      if (Array.isArray(saved)) this.departures = saved.slice(-this.limit);
    } catch (error) {
      this.logger?.error(`Reading the departure log failed: ${error.message}`);
    }
  }

  /** Write the log (atomic: temporary file, then rename). */
  save() {
    if (!this.filePath) return;
    fs.mkdirSync(path.dirname(this.filePath), {recursive: true});
    fs.writeFileSync(`${this.filePath}.tmp`, JSON.stringify(this.departures));
    fs.renameSync(`${this.filePath}.tmp`, this.filePath);
  }
}
