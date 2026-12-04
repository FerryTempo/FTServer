/**
 * FTData.js
 * ============
 * Handles Ferry Tempo domain data, including conversion from WSDOT vessel data.
 */
import { 
  getCurrentEpochSeconds, 
  getEpochSecondsFromWSDOT, 
  getHumanDateFromEpochSeconds, 
  getProgress, 
  updateAverage, 
  getAverage, 
  addCrossingSample,
  getCrossingHistory,
  recordSailingCrossingTime,
  recordSailingDepartureDelay,
  recordSailingCancelled,
  getCancelledSailings,
  getSailingLog,
  recordSailingState,
  recordVesselEvent,
  getVesselEvents,
  recordRepositionMove,
  getRepositionLog,
  getSailingStates,
  getSailingDayId,
  getRouteFromTerminals 
} from './Utils.js';
import routeFTData from '../data/RouteFTData.js';
import {bestArrivalEta, estimateRemainingSeconds, routeLengthKm} from './ArrivalEstimate.js';
import routePositionData from '../data/RoutePositionData.js';
import Logger from './Logger.js';
import {isWsfRoute, systemRoutes} from '../data/systems/SystemRoutes.js';
import {minimumCrossingSeconds} from './systems/RouteGeometry.js';

const logger = new Logger();
const boatArrivalCache = {};
const boatDepartureCache = {};
const boatObservedLeftDockCache = {};
// The sailing each boat is on, as WSF reported it while the boat was docked (the sailing it was about to make).
// Underway, WSF can drop ScheduledDeparture (0) or switch it to a later sailing; the crossing stays bound to this.
// WSF only: the other systems' records (SystemVessels) decide the sailing as the boat leaves and keep it.
const boatBoundScheduledDepartureCache = {};
const boatLastDepartureDelayCache = {};
const portDepartureDelayCache = {};
const vesselCache = {};
const boatLastStopCache = {};
const portLastStopCache = {};
const portLastDepartureDelayCache = {};
const boatStopArrivalCache = {};
const vesselDockStateCache = {};
// An empty repositioning move each boat is making (it left dock with no sailing), until it docks.
const boatRepositionCache = {};
// When a boat last docked was first reported off the dock without WSF's LeftDock, while it is held at
// the dock until it has moved away (UNDOCK_CONFIRM_PROGRESS).
const boatUndockedSinceCache = {};

// Completed metrics are ordered by departure time, independent of vessel iteration order.
function recordCompletedMetric(cache, key, value, eventTime) {
  if (!Number.isFinite(value) || !Number.isFinite(eventTime) || eventTime <= 0) return;
  if (!cache[key] || cache[key].sailingDayId !== getSailingDayId(eventTime) || eventTime >= cache[key].eventTime) {
    cache[key] = {value, eventTime, sailingDayId: getSailingDayId(eventTime)};
  }
}

function getCompletedMetric(cache, key, eventTime) {
  return cache[key]?.sailingDayId === getSailingDayId(eventTime) ? cache[key].value : null;
}

const AVERAGE_METRICS = {
  crossingTime: 'CrossingTime',
  boatStopTimer: 'BoatStopTimer',
  portStopTimer: 'PortStopTimer',
};

const MIN_CROSSING_AVERAGE_SAMPLES_FOR_ETA = 2;
const MIN_PLAUSIBLE_CROSSING_FACTOR = 0.55;
const MAX_PLAUSIBLE_CROSSING_FACTOR = 1.75;
const systemMinimumCrossingSeconds = Object.fromEntries(Object.entries(systemRoutes)
    .map(([routeId, route]) => [routeId, minimumCrossingSeconds(route.path)]).filter(([, seconds]) => seconds));
// A departure this long before its ScheduledDeparture, or this long after it, isn't that sailing.
const REPOSITION_EARLY_SECONDS = 30 * 60;
const REPOSITION_LATE_SECONDS = 3 * 60 * 60;
// An empty move taking longer than this many default crossings is dropped (a stop elsewhere, or missed data).
const MAX_REPOSITION_CROSSING_FACTOR = 3;
// Route progress a boat reported off the dock must reach before that counts as leaving.
const UNDOCK_CONFIRM_PROGRESS = 0.02;

const TRIANGLE_LEG_ABBREVIATIONS = new Set(['f-v', 's-v', 'f-s']);
const WSF_TRIANGLE_ROUTE_ABBREVIATIONS = new Set(['f-v-s', 'f-v', 's-v', 'f-s']);

function getAverageKey(metric, key) {
  return `${metric}:${key}`;
}

function normalizeTriangleRouteAbbreviation(routeAbbreviation, departingTerminalName, arrivingTerminalName) {
  if (!WSF_TRIANGLE_ROUTE_ABBREVIATIONS.has(routeAbbreviation)) {
    return routeAbbreviation;
  }

  const terminalRoute = getRouteFromTerminals(departingTerminalName, arrivingTerminalName);
  if (TRIANGLE_LEG_ABBREVIATIONS.has(terminalRoute)) {
    return terminalRoute;
  }
  return TRIANGLE_LEG_ABBREVIATIONS.has(routeAbbreviation) ? routeAbbreviation : null;
}

// Vashon sits between Fauntleroy and Southworth: a sailing listed to both stops there first, unless WSF
// notes otherwise ("Via Southworth" on the Vashon listing, "Direct route" on the Southworth one).
const VASHON_TERMINAL_ID = 22;
// A docked boat is still on a scheduled sailing this long after its departure time (it's running late).
const TRIANGLE_LATE_SAILING_SECONDS = 45 * 60;
// The sailing each triangle boat is on by the daily schedule: {terminalID, sailing} while at or just off
// that terminal, and the last sailing it left on (departed), so its next sailing from a terminal is later.
const triangleSailingCache = {};

function getTriangleTerminal(terminalID) {
  for (const leg of TRIANGLE_LEG_ABBREVIATIONS) {
    for (const port of Object.values(routeFTData[leg]?.portData || {})) {
      if (port.TerminalID == terminalID) {
        return port;
      }
    }
  }
  return null;
}

/**
 * Each triangle boat's sailings for the day from WSF's daily schedule, which names the boat on every
 * sailing (and drops a boat cut for the day, such as for a crew shortage). WSF lists a stop-over sailing
 * (Fauntleroy to Vashon, then Southworth) under both terminal pairs; here it's one sailing, stops in order.
 * @param {object} scheduleData - WSF schedules by route abbreviation.
 * @return {Map|null} VesselID -> [{departingTime, departingTerminalID, arrivingTerminalIDs}] by time;
 *     null when no triangle schedule is loaded.
 */
export function buildTriangleItineraries(scheduleData) {
  if (!scheduleData) {
    return null;
  }
  const sailingsByKey = new Map();
  for (const leg of TRIANGLE_LEG_ABBREVIATIONS) {
    for (const terminalCombo of scheduleData[leg]?.TerminalCombos || []) {
      for (const scheduleTime of terminalCombo.Times || []) {
        const departingTime = getEpochSecondsFromWSDOT(scheduleTime.DepartingTime);
        if (!departingTime || scheduleTime.VesselID == null) {
          continue;
        }
        const key = `${scheduleTime.VesselID}:${terminalCombo.DepartingTerminalID}:${departingTime}`;
        const sailing = sailingsByKey.get(key) || {
          vesselID: scheduleTime.VesselID,
          departingTime,
          departingTerminalID: terminalCombo.DepartingTerminalID,
          stops: [],
        };
        const notes = (scheduleTime.AnnotationIndexes || [])
            .map((index) => terminalCombo.Annotations?.[index] || '')
            .join(' ');
        if (!sailing.stops.some((stop) => stop.terminalID === terminalCombo.ArrivingTerminalID)) {
          sailing.stops.push({terminalID: terminalCombo.ArrivingTerminalID, via: /\bvia\b/i.test(notes)});
        }
        sailingsByKey.set(key, sailing);
      }
    }
  }
  if (sailingsByKey.size === 0) {
    return null;
  }

  const stopRank = (stop) => (stop.via ? 2 : (stop.terminalID == VASHON_TERMINAL_ID ? 0 : 1));
  const itineraries = new Map();
  for (const {vesselID, stops, ...sailing} of sailingsByKey.values()) {
    sailing.arrivingTerminalIDs = stops
        .sort((first, second) => stopRank(first) - stopRank(second))
        .map((stop) => stop.terminalID);
    if (!itineraries.has(vesselID)) {
      itineraries.set(vesselID, []);
    }
    itineraries.get(vesselID).push(sailing);
  }
  for (const itinerary of itineraries.values()) {
    itinerary.sort((first, second) => first.departingTime - second.departingTime);
  }
  return itineraries;
}

/**
 * The sailing a triangle boat is on by the daily schedule. WSF's ScheduledDeparture for a triangle boat
 * often skips ahead to its next sailing from the terminal, mostly when it's late or at a stop-over, and
 * the destination with it: on 2026-11-04 the Kittitas left Vashon at 5:34 on the 5:25 to Southworth,
 * reported as the 6:15 to Fauntleroy; 8 of the day's 57 triangle departures were tied to a later sailing.
 * Docked, it's the boat's first sailing from the terminal after the last one it left on (and not long
 * past); once off the dock, the one it was docked for, unless it left well before it (an empty move).
 * @param {Map|null} itineraries - From buildTriangleItineraries.
 * @param {number} vesselID - The boat.
 * @param {object} observation - {terminalID, atDock, reportedDeparture (epoch seconds or 0), referenceTime}.
 * @return {object|null} {sailing} for the sailing it's on; {unscheduled: true} when it has no sailings
 *     left today; null when the schedule doesn't settle it (WSF's report stands).
 */
export function resolveTriangleSailing(itineraries, vesselID, {terminalID, atDock, reportedDeparture, referenceTime}) {
  if (!itineraries || !referenceTime) {
    return null;
  }
  // A schedule left over from yesterday says nothing about today's boats.
  const sailingDayId = getSailingDayId(referenceTime);
  const coversToday = [...itineraries.values()].some((itinerary) =>
    itinerary.some((sailing) => getSailingDayId(sailing.departingTime) === sailingDayId));
  if (!coversToday) {
    return null;
  }
  const itinerary = itineraries.get(vesselID) || [];
  const remaining = itinerary.filter((sailing) =>
    sailing.departingTime >= referenceTime - TRIANGLE_LATE_SAILING_SECONDS);
  const state = triangleSailingCache[vesselID] ??= {};
  if (state.departed && getSailingDayId(state.departed.departingTime) !== sailingDayId) {
    delete state.departed;
  }
  const unsettled = remaining.length === 0 ? {unscheduled: true} : null;

  if (atDock) {
    const afterDeparted = (sailing) => !state.departed || sailing.departingTime > state.departed.departingTime;
    let sailing = remaining.find((candidate) => candidate.departingTerminalID == terminalID &&
      afterDeparted(candidate));
    // WSF holding the boat on an earlier sailing is it running late, not skipping ahead: keep WSF's.
    if (sailing && reportedDeparture && reportedDeparture < sailing.departingTime) {
      sailing = itinerary.find((candidate) => candidate.departingTerminalID == terminalID &&
        candidate.departingTime === reportedDeparture && afterDeparted(candidate));
    }
    state.current = sailing ? {terminalID, sailing} : null;
    return sailing ? {sailing} : unsettled;
  }

  const current = state.current;
  if (current?.terminalID == terminalID &&
      referenceTime >= current.sailing.departingTime - REPOSITION_EARLY_SECONDS) {
    state.departed = current.sailing;
    return {sailing: current.sailing};
  }
  return unsettled;
}

function getRouteVesselAverageKey(metric, routeAbbreviation, vesselName) {
  return getAverageKey(metric, `${routeAbbreviation}:${vesselName}`);
}

function isPlausibleCrossingSeconds(routeAbbreviation, crossingSeconds) {
  const defaultCrossingSeconds = routeFTData[routeAbbreviation]?.defaultCrossingSeconds || 0;
  if (!defaultCrossingSeconds || !Number.isFinite(crossingSeconds)) {
    return false;
  }
  // The other systems' routes have paths: no faster than a ferry can cross them. WSF's keep the fraction.
  const minimum = systemMinimumCrossingSeconds[routeAbbreviation] ?? defaultCrossingSeconds * MIN_PLAUSIBLE_CROSSING_FACTOR;
  return crossingSeconds >= minimum &&
    crossingSeconds <= defaultCrossingSeconds * MAX_PLAUSIBLE_CROSSING_FACTOR;
}

/**
 * The boat's average crossing time on this route over the last week (kept across days and restarts),
 * once it has enough plausible samples.
 * @param {string} routeAbbreviation - Route.
 * @param {string} vesselName - Boat.
 * @param {number} eventTime - Current time, epoch seconds.
 * @return {number|null} Seconds, or null when there isn't enough history.
 */
function getWeekCrossingSeconds(routeAbbreviation, vesselName, eventTime) {
  const crossingStats = getCrossingHistory(
    getRouteVesselAverageKey(AVERAGE_METRICS.crossingTime, routeAbbreviation, vesselName),
    eventTime,
  );
  return crossingStats?.count >= MIN_CROSSING_AVERAGE_SAMPLES_FOR_ETA &&
    isPlausibleCrossingSeconds(routeAbbreviation, crossingStats.average) ?
    crossingStats.average :
    null;
}

function getEtaCrossingSeconds(routeAbbreviation, vesselName, eventTime) {
  return getWeekCrossingSeconds(routeAbbreviation, vesselName, eventTime) ||
    routeFTData[routeAbbreviation]?.defaultCrossingSeconds || 0;
}

/**
 * Whether a departure is an empty repositioning move: WSF has no sailing for the boat, or the sailing it
 * shows is too far from when the boat actually left to be the one it is making.
 * @param {number} scheduledDeparture - The sailing bound to the departure (0/null for none).
 * @param {number} departureTime - When the boat left, epoch seconds.
 * @return {boolean} True for a move with no sailing.
 */
export function isRepositionDeparture(scheduledDeparture, departureTime) {
  if (!scheduledDeparture) return true;
  return departureTime < scheduledDeparture - REPOSITION_EARLY_SECONDS ||
    departureTime > scheduledDeparture + REPOSITION_LATE_SECONDS;
}

function getPortDelayCacheKey(routeAbbreviation, portKey) {
  return `${routeAbbreviation}:${portKey}`;
}

function getPortDelayCacheValue(cacheKey, eventTime) {
  const cachedDelay = portDepartureDelayCache[cacheKey];
  if (!cachedDelay) {
    return null;
  }
  return cachedDelay.sailingDayId === getSailingDayId(eventTime) ? cachedDelay.boatDelay : null;
}

function getBoatLastDepartureDelay(vesselName, eventTime) {
  const cachedDelay = boatLastDepartureDelayCache[vesselName];
  if (!cachedDelay) {
    return null;
  }
  return cachedDelay.sailingDayId === getSailingDayId(eventTime) ? cachedDelay.departureDelay : null;
}

function setBoatLastDepartureDelay(vesselName, departureDelay, eventTime) {
  boatLastDepartureDelayCache[vesselName] = {
    departureDelay,
    sailingDayId: getSailingDayId(eventTime),
  };
}

function updatePortDelayCandidate(candidates, routeAbbreviation, portKey, boatDelay, atDock, epochLeftDock, epochTimeStamp) {
  const cacheKey = getPortDelayCacheKey(routeAbbreviation, portKey);
  const nextCandidate = {
    boatDelay,
    atDock,
    eventTime: atDock ? epochTimeStamp : (epochLeftDock || epochTimeStamp),
  };

  const currentCandidate = candidates[cacheKey];
  if (!currentCandidate) {
    candidates[cacheKey] = nextCandidate;
    return;
  }

  if (nextCandidate.atDock && !currentCandidate.atDock) {
    candidates[cacheKey] = nextCandidate;
    return;
  }

  if (nextCandidate.atDock === currentCandidate.atDock && nextCandidate.eventTime >= currentCandidate.eventTime) {
    candidates[cacheKey] = nextCandidate;
  }
}

/**
 * Whether a docked boat's overdue ScheduledDeparture looks stale (WSF metadata not updated) rather than
 * late: the same vessel position's next sailing from this port has already passed (about a round trip
 * later). Without vessel assignments in the schedule, any later slot having passed counts.
 * @param {Array} scheduleRows - The port's {departingTime, vesselPosition} rows, by time.
 * @param {number} sailing - The docked boat's scheduled departure.
 * @param {number} referenceTime - Epoch seconds.
 * @return {boolean} Whether to stop treating it as the next sailing.
 */
function isStaleDockedSailing(scheduleRows, sailing, referenceTime) {
  const sailingRow = scheduleRows.find((scheduleRow) => scheduleRow.departingTime === sailing);
  const vesselPosition = sailingRow?.vesselPosition ?? null;
  const nextSlot = scheduleRows.find((scheduleRow) => scheduleRow.departingTime > sailing &&
      (vesselPosition === null || Number(scheduleRow.vesselPosition) === Number(vesselPosition)));
  return Boolean(nextSlot) && referenceTime >= nextSlot.departingTime;
}

function applyScheduleData(
  ferryTempoData,
  scheduleData,
  referenceTime,
  activeScheduledDepartureCandidates,
  scheduleAssignments,
  arrivingBoats = [],
) {
  if (!scheduleData) {
    return;
  }

  for (const routeAbbreviation in ferryTempoData) {
    const routeSchedule = scheduleData[routeAbbreviation];
    if (!routeSchedule?.TerminalCombos) {
      continue;
    }

    for (const portKey of ['portWN', 'portES']) {
      const portData = ferryTempoData[routeAbbreviation].portData[portKey];
      const scheduleRows = routeSchedule.TerminalCombos
          .filter((terminalCombo) => terminalCombo.DepartingTerminalID === portData.TerminalID)
          .flatMap((terminalCombo) => terminalCombo.Times || [])
          .map((scheduleTime) => ({
            departingTime: getEpochSecondsFromWSDOT(scheduleTime.DepartingTime),
            vesselPosition: scheduleTime.VesselPositionNum ?? null,
            isCancelled: scheduleTime.IsCancelled === true,
          }))
          .filter((scheduleRow) => scheduleRow.departingTime > 0)
          .sort((first, second) => first.departingTime - second.departingTime);
      const scheduleList = scheduleRows.map((scheduleRow) => scheduleRow.departingTime);

      const portCacheKey = getPortDelayCacheKey(routeAbbreviation, portKey);
      // Cancelled: recorded from WSF's sailing space (kept for the day), or flagged in the schedule.
      const cancelled = getCancelledSailings(portCacheKey, referenceTime);
      for (const scheduleRow of scheduleRows) {
        if (scheduleRow.isCancelled) {
          cancelled.add(scheduleRow.departingTime);
        }
      }
      const activeCandidate = activeScheduledDepartureCandidates[portCacheKey];
      // Each sailing's state for PortSailingStates: cancelled, boarding (the sailing a boat docked here
      // is on), otherwise upcoming. Departed sailings are recorded as they leave.
      const isBoarding = (departingTime) => departingTime === activeCandidate &&
          !isStaleDockedSailing(scheduleRows, activeCandidate, referenceTime);
      const portScheduleAssignments = scheduleRows.map((scheduleRow) => [
        scheduleRow.departingTime,
        scheduleRow.vesselPosition,
        cancelled.has(scheduleRow.departingTime) ?
          'cancelled' :
          (isBoarding(scheduleRow.departingTime) ? 'boarding' : 'upcoming'),
      ]);
      scheduleAssignments[portCacheKey] = portScheduleAssignments;
      // Not more than this far behind: a stale WSF value can't hold the next sailing in the past for good.
      const oldestLiveSailing = referenceTime - (3 * 60 * 60);
      const isLive = (departingTime) => departingTime >= oldestLiveSailing && !cancelled.has(departingTime);
      const scheduleCandidate = scheduleList.find((departingTime) => departingTime >= referenceTime &&
          !cancelled.has(departingTime)) ?? null;

      // The next sailing comes from the boats, however late: a boat docked here departs on the sailing
      // WSF reports for it until it leaves; a boat crossing here departs on its vessel position's next
      // sailing here after the sailing it's on. The earliest of those; otherwise the next on the schedule.
      const boatCandidates = [];
      if (scheduleList.includes(activeCandidate) && isLive(activeCandidate) &&
          !isStaleDockedSailing(scheduleRows, activeCandidate, referenceTime)) {
        boatCandidates.push(activeCandidate);
      }
      for (const boat of arrivingBoats) {
        if (boat.routeAbbreviation !== routeAbbreviation || boat.portKey !== portKey) {
          continue;
        }
        const nextSailing = scheduleRows.find((scheduleRow) => Number(scheduleRow.vesselPosition) === boat.vesselPosition &&
            scheduleRow.departingTime > boat.sailingDeparture + 60 &&
            !cancelled.has(scheduleRow.departingTime));
        if (nextSailing && isLive(nextSailing.departingTime)) {
          boatCandidates.push(nextSailing.departingTime);
        }
      }

      portData.NextScheduledDeparture = boatCandidates.length > 0 ?
        Math.min(...boatCandidates) :
        scheduleCandidate;
    }
  }
}

function decodeBasicHtmlEntities(value) {
  if (!value) {
    return '';
  }

  return value
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'");
}

function cleanTextEncoding(value) {
  return value
      .replace(/\u00e2\u20ac\u2122/g, "'")
      .replace(/\u00e2\u20ac\u0153/g, '"')
      .replace(/\u00e2\u20ac\u009d/g, '"')
      .replace(/\u00e2\u20ac\u201c/g, '-')
      .replace(/\u00e2\u20ac\u201d/g, '-')
      .replace(/\u00e2\u20ac\u00a2/g, '-')
      .replace(/\u00c2/g, ' ');
}

function getPlainTextFromHtml(value) {
  return cleanTextEncoding(decodeBasicHtmlEntities(String(value || '').replace(/<[^>]*>/g, ' ')))
      .replace(/\s+/g, ' ')
      .trim();
}

function normalizeAlertText(value) {
  return String(value || '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
}

function getAlertKey(alert) {
  return `${normalizeAlertText(alert.Title)}|${normalizeAlertText(alert.Text)}`;
}

function addRouteAlert(routeData, alert) {
  if (!alert.Title && !alert.Text) {
    return;
  }

  routeData.RouteAlerts = routeData.RouteAlerts || [];
  const alertKey = getAlertKey(alert);
  const existingKeys = new Set(routeData.RouteAlerts.map(getAlertKey));
  if (!existingKeys.has(alertKey)) {
    routeData.RouteAlerts.push(alert);
  }
}

function getNormalizedTerminalBulletin(bulletin) {
  return {
    Title: bulletin.BulletinTitle || '',
    Text: getPlainTextFromHtml(bulletin.BulletinText || ''),
    SortSeq: bulletin.BulletinSortSeq ?? null,
    LastUpdated: getEpochSecondsFromWSDOT(bulletin.BulletinLastUpdated),
  };
}

function liftDuplicateTerminalAlerts(routeData) {
  const westPort = routeData.portData.portWN;
  const eastPort = routeData.portData.portES;
  const westAlerts = westPort.TerminalAlerts || [];
  const eastAlerts = eastPort.TerminalAlerts || [];
  const eastAlertsByKey = Object.fromEntries(eastAlerts.map((alert) => [getAlertKey(alert), alert]));
  const duplicateKeys = new Set(
      westAlerts
          .map(getAlertKey)
          .filter((alertKey) => alertKey !== '|' && eastAlertsByKey[alertKey]),
  );

  if (duplicateKeys.size === 0) {
    return;
  }

  for (const alert of westAlerts) {
    const alertKey = getAlertKey(alert);
    if (!duplicateKeys.has(alertKey)) {
      continue;
    }

    addRouteAlert(routeData, {
      ...alert,
      Source: 'TerminalBulletin',
      TerminalIDs: [westPort.TerminalID, eastPort.TerminalID],
    });
  }

  westPort.TerminalAlerts = westAlerts.filter((alert) => !duplicateKeys.has(getAlertKey(alert)));
  eastPort.TerminalAlerts = eastAlerts.filter((alert) => !duplicateKeys.has(getAlertKey(alert)));
}

function applyTerminalBulletinData(ferryTempoData, terminalBulletinData) {
  if (!Array.isArray(terminalBulletinData)) {
    return;
  }

  const bulletinsByTerminalId = Object.fromEntries(
      terminalBulletinData.map((terminalBulletin) => [terminalBulletin.TerminalID, terminalBulletin]),
  );

  for (const routeAbbreviation in ferryTempoData) {
    for (const portKey of ['portWN', 'portES']) {
      const portData = ferryTempoData[routeAbbreviation].portData[portKey];
      const terminalBulletin = bulletinsByTerminalId[portData.TerminalID];
      portData.TerminalAlerts = (terminalBulletin?.Bulletins || [])
          .map(getNormalizedTerminalBulletin)
          .sort((first, second) => (first.SortSeq ?? 0) - (second.SortSeq ?? 0));
    }
    liftDuplicateTerminalAlerts(ferryTempoData[routeAbbreviation]);
  }
}

function applyTerminalLocationData(ferryTempoData, terminalLocationData) {
  if (!Array.isArray(terminalLocationData)) {
    return;
  }

  const locationsByTerminalId = Object.fromEntries(
      terminalLocationData.map((terminalLocation) => [terminalLocation.TerminalID, terminalLocation]),
  );

  for (const routeAbbreviation in ferryTempoData) {
    for (const portKey of ['portWN', 'portES']) {
      const portData = ferryTempoData[routeAbbreviation].portData[portKey];
      const terminalLocation = locationsByTerminalId[portData.TerminalID];
      if (!terminalLocation) {
        continue;
      }

      portData.TerminalLatitude = terminalLocation.Latitude;
      portData.TerminalLongitude = terminalLocation.Longitude;
    }
  }
}

function applyScheduleAlertData(ferryTempoData, scheduleAlertData) {
  if (!Array.isArray(scheduleAlertData)) {
    return;
  }

  for (const routeAbbreviation in ferryTempoData) {
    const routeData = ferryTempoData[routeAbbreviation];
    const routeId = Number(routeData.routeID);
    for (const scheduleAlert of scheduleAlertData) {
      const affectedRouteIds = (scheduleAlert.AffectedRouteIDs || []).map(Number);
      if (!affectedRouteIds.includes(routeId)) {
        continue;
      }

      const title = scheduleAlert.AlertFullTitle || scheduleAlert.RouteAlertText || scheduleAlert.AlertDescription || '';
      const html = scheduleAlert.BulletinText ||
          scheduleAlert.HomepageAlertText ||
          scheduleAlert.RouteAlertText ||
          scheduleAlert.AlertDescription ||
          title;

      addRouteAlert(routeData, {
        Title: title,
        Text: getPlainTextFromHtml(html),
        Source: 'ScheduleAlert',
        PublishDate: getEpochSecondsFromWSDOT(scheduleAlert.PublishDate),
        SortSeq: scheduleAlert.SortSeq ?? null,
        AffectedRouteIDs: affectedRouteIds,
        RouteAlertFlag: Boolean(scheduleAlert.RouteAlertFlag),
        BulletinFlag: Boolean(scheduleAlert.BulletinFlag),
        CommunicationFlag: Boolean(scheduleAlert.CommunicationFlag),
      });
    }
  }
}

function getMatchingArrivalSpace(departureSpace, arrivingTerminalId) {
  return (departureSpace.SpaceForArrivalTerminals || []).find((arrivalSpace) => {
    return arrivalSpace.TerminalID === arrivingTerminalId ||
        (arrivalSpace.ArrivalTerminalIDs || []).includes(arrivingTerminalId);
  });
}

function getVehicleSpaceForPort(terminalSpaceData, arrivingTerminalId, targetDeparture, referenceTime) {
  const departures = (terminalSpaceData?.DepartingSpaces || [])
      .map((departureSpace) => ({
        departureSpace,
        arrivalSpace: getMatchingArrivalSpace(departureSpace, arrivingTerminalId),
        departureTime: getEpochSecondsFromWSDOT(departureSpace.Departure),
      }))
      .filter((space) => space.arrivalSpace && space.departureTime > 0)
      .sort((first, second) => first.departureTime - second.departureTime);

  if (departures.length === 0) {
    return null;
  }

  return departures.find((space) => targetDeparture && space.departureTime === targetDeparture) ||
      departures.find((space) => space.departureTime >= referenceTime) ||
      null;
}

/**
 * Record WSF-cancelled departures (terminal sailing space IsCancelled) in each port's sailing log. WSF only
 * lists upcoming departures, so each is recorded while visible and kept for the sailing day. A terminal's
 * departures can serve several routes; only those to this route's other terminal count.
 * @param {object} ferryTempoData - Route data.
 * @param {Array} terminalSailingSpaceData - WSF terminal sailing space data.
 * @param {number} referenceTime - Epoch seconds.
 */
function recordCancelledSailings(ferryTempoData, terminalSailingSpaceData, referenceTime) {
  if (!Array.isArray(terminalSailingSpaceData)) {
    return;
  }
  const spacesByTerminalId = Object.fromEntries(
      terminalSailingSpaceData.map((terminalSpaceData) => [terminalSpaceData.TerminalID, terminalSpaceData]),
  );
  const oppositePortKey = {portWN: 'portES', portES: 'portWN'};
  for (const routeAbbreviation in ferryTempoData) {
    const routeData = ferryTempoData[routeAbbreviation];
    for (const portKey of ['portWN', 'portES']) {
      const terminalSpaceData = spacesByTerminalId[routeData.portData[portKey].TerminalID];
      const arrivingTerminalId = routeData.portData[oppositePortKey[portKey]].TerminalID;
      for (const departureSpace of terminalSpaceData?.DepartingSpaces || []) {
        if (!departureSpace.IsCancelled || !getMatchingArrivalSpace(departureSpace, arrivingTerminalId)) {
          continue;
        }
        const departureTime = getEpochSecondsFromWSDOT(departureSpace.Departure);
        if (departureTime > 0) {
          recordSailingCancelled(getPortDelayCacheKey(routeAbbreviation, portKey), departureTime, referenceTime);
        }
      }
    }
  }
}

function applyTerminalSailingSpaceData(ferryTempoData, terminalSailingSpaceData, referenceTime) {
  if (!Array.isArray(terminalSailingSpaceData)) {
    return;
  }

  const spacesByTerminalId = Object.fromEntries(
      terminalSailingSpaceData.map((terminalSpaceData) => [terminalSpaceData.TerminalID, terminalSpaceData]),
  );

  for (const routeAbbreviation in ferryTempoData) {
    const routeData = ferryTempoData[routeAbbreviation];
    const oppositePortKey = {
      portWN: 'portES',
      portES: 'portWN',
    };

    for (const portKey of ['portWN', 'portES']) {
      const portData = routeData.portData[portKey];
      const arrivingPortData = routeData.portData[oppositePortKey[portKey]];
      const terminalSpaceData = spacesByTerminalId[portData.TerminalID];
      const vehicleSpace = getVehicleSpaceForPort(
          terminalSpaceData,
          arrivingPortData.TerminalID,
          portData.NextScheduledDeparture,
          referenceTime,
      );

      if (!vehicleSpace) {
        portData.VehicleSpacesRemaining = null;
        portData.VehicleSpaces = null;
        continue;
      }

      portData.VehicleSpacesRemaining = vehicleSpace.arrivalSpace.DisplayDriveUpSpace ?
        vehicleSpace.arrivalSpace.DriveUpSpaceCount :
        null;
      portData.VehicleSpaces = {
        Departure: vehicleSpace.departureTime,
        IsCancelled: vehicleSpace.departureSpace.IsCancelled,
        DisplayDriveUpSpace: vehicleSpace.arrivalSpace.DisplayDriveUpSpace,
        DriveUpSpaceCount: vehicleSpace.arrivalSpace.DriveUpSpaceCount,
        MaxSpaceCount: vehicleSpace.arrivalSpace.MaxSpaceCount ?? vehicleSpace.departureSpace.MaxSpaceCount,
      };
    }
  }
}

function movePortDiagnosticFieldsToBottom(ferryTempoData) {
  for (const routeAbbreviation in ferryTempoData) {
    for (const portKey of ['portWN', 'portES']) {
      const portData = ferryTempoData[routeAbbreviation].portData[portKey];
      const terminalAlerts = portData.TerminalAlerts;
      const portSailingLog = portData.PortSailingLog;
      delete portData.TerminalAlerts;
      delete portData.PortSailingLog;
      if (terminalAlerts !== undefined) {
        portData.TerminalAlerts = terminalAlerts;
      }
      portData.PortSailingLog = portSailingLog;
    }
  }
}

export default {
  /**
   * Crunches the ferry data into the proper Ferry Tempo format.
   * @param {object} vesselData - VesselData object containing updated WSDOT ferry data
   * @return {object} updated Ferry Tempo data object.
   */
  processFerryData: (
    vesselData,
    scheduleData = null,
    scheduleAlertData = null,
    terminalBulletinData = null,
    terminalSailingSpaceData = null,
    terminalLocationData = null,
  ) => {
    // Create a fresh ferryTempoData object to fill
    const updatedFerryTempoData = JSON.parse(JSON.stringify(routeFTData));

    // Cache to see if we updated a route + direction yet in this loop
    const routeDirCache = {};
    // Seconds until the arriving port's chosen inbound boat arrives, to keep the nearest of two boats.
    const portArrivalSecondsCache = {};
    const portDelayCandidates = {};
    const activeScheduledDepartureCandidates = {};
    // Boats underway: the terminal they're heading to and the sailing they're on, to find their next sailing
    // there (applyScheduleData).
    const arrivingBoats = [];
    const scheduleAssignments = {};
    let latestEventTime = 0;
    const triangleItineraries = buildTriangleItineraries(scheduleData);

    // Loop through all ferry data looking for matching routes
    for (const vessel of vesselData) {
      // TODO: Remove unused values from spread
      const {
        VesselID,
        VesselName,
        Mmsi,
        DepartingTerminalID,
        DepartingTerminalName,
        DepartingTerminalAbbrev,
        ArrivingTerminalID: reportedArrivingTerminalID,
        ArrivingTerminalName: reportedArrivingTerminalName,
        ArrivingTerminalAbbrev: reportedArrivingTerminalAbbrev,
        Latitude,
        Longitude,
        Speed,
        Heading,
        InService,
        AtDock: reportedAtDock,
        LeftDock,
        Eta,
        // EtaBasis,
        ScheduledDeparture,
        OpRouteAbbrev,
        VesselPositionNum,
        // SortSeq,
        // ManagedBy,
        TimeStamp,
        // Undocumented fields that show up in responses
        // VesselWatchShutID,
        VesselWatchShutMsg,
        VesselWatchShutFlag,
        // VesselWatchMsg,
        // VesselWatchStatus
      } = vessel;

      let routeAbbreviation = OpRouteAbbrev?.[0];
      let vesselPositionNumber = VesselPositionNum;
      let ArrivingTerminalID = reportedArrivingTerminalID;
      let ArrivingTerminalName = reportedArrivingTerminalName;
      let ArrivingTerminalAbbrev = reportedArrivingTerminalAbbrev;
      let scheduleCorrectedDeparture = 0;

      // A triangle boat's sailing by the daily schedule, over WSF's when they differ (resolveTriangleSailing):
      // its leg, destination and, docked, its departure.
      const isTriangleVessel = WSF_TRIANGLE_ROUTE_ABBREVIATIONS.has(routeAbbreviation);
      const reportedDeparture = getEpochSecondsFromWSDOT(ScheduledDeparture);
      const triangleSailing = isTriangleVessel ?
        resolveTriangleSailing(triangleItineraries, VesselID, {
          terminalID: DepartingTerminalID,
          atDock: reportedAtDock,
          reportedDeparture,
          referenceTime: getEpochSecondsFromWSDOT(TimeStamp) || getCurrentEpochSeconds(),
        }) :
        null;
      if (triangleSailing?.sailing) {
        const {sailing} = triangleSailing;
        const firstStop = sailing.arrivingTerminalIDs[0];
        if (ArrivingTerminalID != firstStop) {
          const arrivingTerminal = getTriangleTerminal(firstStop);
          if (ArrivingTerminalID) {
            logger.debug(`${VesselName}: WSF reports ${DepartingTerminalAbbrev} to ${ArrivingTerminalAbbrev}; ` +
              `scheduled to ${arrivingTerminal.TerminalAbbrev}`);
          }
          ArrivingTerminalID = arrivingTerminal.TerminalID;
          ArrivingTerminalName = arrivingTerminal.TerminalName;
          ArrivingTerminalAbbrev = arrivingTerminal.TerminalAbbrev;
        }
        if (reportedAtDock && reportedDeparture !== sailing.departingTime) {
          scheduleCorrectedDeparture = sailing.departingTime;
        }
      }

      // if the routeAbbreviation is null, try to compute the route or fallback on cached data if the boat is InService.
      if (routeAbbreviation == null) {
        if (InService) {
          // Compute the route from the terminals, but this will return null if either terminal name is null. So fallback on the cached data.
          const computedRoute = getRouteFromTerminals(DepartingTerminalName, ArrivingTerminalName);

          // see if we have a last known route and last known position in our cache
          const lastKnownRoute = vesselCache[VesselID]?.LastKnownRoute ?? null;
          const lastKnownPosition = vesselCache[VesselID]?.LastKnownPosition ?? null;

          if (computedRoute) {
            if (lastKnownRoute && computedRoute != lastKnownRoute) {
              logger.info('Computed route: ' + computedRoute + ' differs from cached route: ' + vesselCache[VesselID]['LastKnownRoute']);
            }
            routeAbbreviation = computedRoute;
          } else {
            routeAbbreviation = lastKnownRoute;
          }
          if (routeAbbreviation) {
            logger.info('Empty route list for in service boat: ' + VesselName + ' asserting route: ' + routeAbbreviation);
          }

          if (vesselPositionNumber === null) {
            vesselPositionNumber = lastKnownPosition;
          }
        }
      } else {
        // Only ever update our cache with valid data received from WSDOT.
        routeAbbreviation = normalizeTriangleRouteAbbreviation(
            routeAbbreviation,
            DepartingTerminalName,
            ArrivingTerminalName,
        ) ?? vesselCache[VesselID]?.LastKnownRoute ?? null;
        if (routeAbbreviation && routeFTData[routeAbbreviation]) {
          vesselCache[VesselID] = {
            'LastKnownRoute'    : routeAbbreviation,
            'LastKnownPosition' : vesselPositionNumber
          }
        }
      }

      // Calculating if a boat is on duty by looking at the system shut flag and message. If the flag is not 0 and the message is out of service, 
      // then the boat is not onDuty
      var onDuty = InService  ? !(VesselWatchShutFlag != 0 && (VesselWatchShutMsg || '').toLowerCase().includes('vessel out of service')) : false;

      // A triangle boat with no destination and no sailings left on today's schedule isn't running (the
      // Salish, docked at Vashon, cut for a crew shortage with the flag still 0, 2026-11-04).
      if (onDuty && !reportedArrivingTerminalID && triangleSailing?.unscheduled) {
        onDuty = false;
      }

      // Debug message for when a boat is going to/from the Fuel Dock, which should be considered off duty.
      if (onDuty && (ArrivingTerminalAbbrev === 'P15' || DepartingTerminalAbbrev === 'P15')) {
        logger.debug (VesselName +  ' is showing Fuel Dock while still on duty. Changing to off duty.');
        onDuty = false;
      }

      // Check if this is a vessel we want to process, which has to be in service and has to be assigned to a route we care about.
      if (InService && routeAbbreviation && routeFTData[routeAbbreviation] && routePositionData[routeAbbreviation]) {
        // Convert relevant times to epoch integers.
        const epochScheduledDeparture = scheduleCorrectedDeparture || getEpochSecondsFromWSDOT(ScheduledDeparture);
        const epochEta = getEpochSecondsFromWSDOT(Eta);
        const epochLeftDock = getEpochSecondsFromWSDOT(LeftDock);
        const epochTimeStamp = getEpochSecondsFromWSDOT(TimeStamp);
        const currentLocation = [Latitude, Longitude];
        if (epochTimeStamp > latestEventTime) {
          latestEventTime = epochTimeStamp;
        }

        let targetRoute;
        let departingPort;
        let arrivingPort;
        let routeData;
        let direction;
        /** Determine departing port (portES vs portWN), route data, and direction.
          * RoutePositionData is stored in "West to East" order.
          * */
        if (routeFTData[routeAbbreviation]['portData']['portES']['TerminalID'] == DepartingTerminalID) {
          targetRoute = updatedFerryTempoData[routeAbbreviation];
          departingPort = 'portES';
          arrivingPort = 'portWN';
          direction = 'WN';
          // Reverse the route data to match "East to West" direction.
          routeData = routePositionData[routeAbbreviation].toReversed();
        } else if (routeFTData[routeAbbreviation]['portData']['portWN']['TerminalID'] == DepartingTerminalID) {
          targetRoute = updatedFerryTempoData[routeAbbreviation];
          departingPort = 'portWN';
          arrivingPort = 'portES';
          direction = 'ES';
          routeData = routePositionData[routeAbbreviation];
        } else {
          logger.error(`Unexpected mapping detected when determining departing port for routeAbbreviation 
              "${routeAbbreviation}", DepartingTerminalID "${DepartingTerminalID}"`);
          continue;
        }

        // A docked boat reported off the dock without WSF's LeftDock stays docked until it has moved away:
        // docking boats flicker AtDock, which logged Walla Walla's 10:20 Edmonds sailing as leaving at 09:58,
        // 21 minutes early, as it docked (2026-11-03). Once it has moved, it left at its first undocked report.
        let AtDock = reportedAtDock;
        if (AtDock || epochLeftDock || !vesselDockStateCache[VesselID]?.atDock) {
          delete boatUndockedSinceCache[VesselName];
        } else if (getProgress(routeData, currentLocation) < UNDOCK_CONFIRM_PROGRESS) {
          boatUndockedSinceCache[VesselName] ??= epochTimeStamp;
          AtDock = true;
        }

        // Bind the crossing to the sailing seen at the dock (see boatBoundScheduledDepartureCache).
        if (AtDock && epochScheduledDeparture && isWsfRoute(routeAbbreviation)) {
          boatBoundScheduledDepartureCache[VesselName] = {
            scheduledDeparture: epochScheduledDeparture,
            departingTerminalID: DepartingTerminalID,
          };
        }
        const boundDeparture = boatBoundScheduledDepartureCache[VesselName];
        const scheduledDeparture = (!AtDock && boundDeparture && isWsfRoute(routeAbbreviation) &&
          boundDeparture.departingTerminalID == DepartingTerminalID) ?
          boundDeparture.scheduledDeparture :
          epochScheduledDeparture;

        // update the boatArrivalCache with the timestamp of the last position update for the vessel. Unset when not at dock.
        let timeAtDock = 0;
        let observedLeftDock = AtDock ? null : (boatObservedLeftDockCache[VesselName] || null);
        if (!AtDock && epochLeftDock) {
          observedLeftDock = null;
          boatObservedLeftDockCache[VesselName] = null;
        } else if (!AtDock && !epochLeftDock && boatArrivalCache[VesselName] && epochTimeStamp &&
            !boatObservedLeftDockCache[VesselName]) {
          observedLeftDock = boatUndockedSinceCache[VesselName] || epochTimeStamp;
          boatObservedLeftDockCache[VesselName] = observedLeftDock;
        }

        // When the boat left: WSF's LeftDock, else the departure we observed (WSF often leaves LeftDock empty).
        const departureTime = epochLeftDock || (AtDock ? 0 : (observedLeftDock || 0));
        if (!AtDock && onDuty && vesselPositionNumber && scheduledDeparture) {
          arrivingBoats.push({
            routeAbbreviation,
            portKey: arrivingPort,
            vesselPosition: Number(vesselPositionNumber),
            sailingDeparture: scheduledDeparture,
          });
        }

        // DepartureDelay: (departure - scheduled) once departed, or (now - scheduled) while still docked past it.
        // Never (now - scheduled) for a boat underway: that grew through the crossing when LeftDock was missing.
        let boatDelay = 0;
        if (departureTime && scheduledDeparture) {
          boatDelay = departureTime - scheduledDeparture;
        } else if (AtDock && scheduledDeparture && epochTimeStamp && (epochTimeStamp > scheduledDeparture)) {
          boatDelay = epochTimeStamp - scheduledDeparture;
        }

        const boatProgress = AtDock ? 0 : getProgress(routeData, currentLocation);
        const effectiveLeftDock = epochLeftDock || observedLeftDock;
        const etaCrossingSeconds = getEtaCrossingSeconds(
          routeAbbreviation,
          VesselName,
          epochLeftDock || epochTimeStamp,
        );

        // One ETA for a boat underway: WSF's while it's still ahead, else ours from where the boat is, how
        // fast and when it left (ArrivalEstimate: nothing WSF-specific, for a backup source too). The
        // countdown, port ETA and ArrivalDelay all follow from it.
        const etaNow = epochTimeStamp || getCurrentEpochSeconds();
        const arrivalEta = AtDock ? null : bestArrivalEta(epochEta, etaNow, estimateRemainingSeconds({
          crossingSeconds: etaCrossingSeconds,
          progress: boatProgress,
          leftDock: effectiveLeftDock,
          now: etaNow,
          speedKnots: Speed,
          routeKm: routeLengthKm(routeAbbreviation, routeData),
        }));
        const estimatedEta = arrivalEta;
        const arrivalTimeEta = arrivalEta ? Math.max(0, arrivalEta - etaNow) : 0;
        // How late it will arrive: its ETA against the scheduled arrival, which is the scheduled departure plus
        // the route's scheduled crossing time.
        const scheduledCrossingSeconds = routeFTData[routeAbbreviation]?.defaultCrossingSeconds || 0;
        const arrivalDelay = arrivalEta && scheduledDeparture && scheduledCrossingSeconds ?
          arrivalEta - (scheduledDeparture + scheduledCrossingSeconds) :
          null;
        const computedArrivalEta = arrivalEta || epochEta;
        // use a combination of route and terminal since Seattle service multiple routes
        let portKey = routeAbbreviation + DepartingTerminalAbbrev;
        const portDelayCacheKey = getPortDelayCacheKey(routeAbbreviation, departingPort);
        const delayEventTime = departureTime || epochTimeStamp;
        // Departures and arrivals for PortVesselEvents, against the bound sailing (as the log). A
        // departure seen before WSF reports LeftDock is updated once it does (recordVesselEvent).
        const previousDockState = vesselDockStateCache[VesselID];
        if (!AtDock && (departureTime || previousDockState?.atDock) && epochTimeStamp) {
          const actualDeparture = departureTime || epochTimeStamp;
          recordVesselEvent(portDelayCacheKey, {
            boat: VesselID,
            kind: 'departure',
            terminal: DepartingTerminalID,
            time: actualDeparture,
            route: routeAbbreviation,
            vesselPosition: vesselPositionNumber,
            scheduledDeparture: scheduledDeparture || null,
          }, actualDeparture);
          if (scheduledDeparture) {
            recordSailingState(
                portDelayCacheKey,
                scheduledDeparture,
                'departed',
                actualDeparture,
                VesselID,
                actualDeparture,
            );
          }
        } else if (AtDock && previousDockState && !previousDockState.atDock && epochTimeStamp) {
          const arrivalRoute = previousDockState.route || routeAbbreviation;
          const arrivalTerminalID = previousDockState.arrivingTerminalID || DepartingTerminalID;
          const arrivalPort = ['portWN', 'portES'].find((candidatePort) => {
            return routeFTData[arrivalRoute].portData[candidatePort].TerminalID === arrivalTerminalID;
          });
          if (arrivalPort) {
            recordVesselEvent(getPortDelayCacheKey(arrivalRoute, arrivalPort), {
              boat: VesselID,
              kind: 'arrival',
              terminal: arrivalTerminalID,
              time: epochTimeStamp,
              route: arrivalRoute,
              vesselPosition: previousDockState.vesselPosition ?? vesselPositionNumber,
            }, epochTimeStamp);
          }
        }
        // Empty repositioning moves for PortRepositionLog: a boat leaving dock with no sailing, logged once it
        // docks at the route's other terminal (by arrival time's sailing day, as crossing times).
        const pendingReposition = boatRepositionCache[VesselID];
        if (!AtDock && epochTimeStamp) {
          if (pendingReposition && pendingReposition.from === DepartingTerminalID) {
            // WSF's LeftDock, once reported, replaces the departure we observed.
            if (epochLeftDock) pendingReposition.left = epochLeftDock;
          } else if (previousDockState?.atDock && previousDockState.terminal === DepartingTerminalID) {
            const left = departureTime || epochTimeStamp;
            if (isRepositionDeparture(scheduledDeparture, left)) {
              boatRepositionCache[VesselID] = {
                route: routeAbbreviation,
                from: DepartingTerminalID,
                to: targetRoute.portData[arrivingPort].TerminalID,
                left,
                vesselPosition: vesselPositionNumber,
              };
            } else {
              delete boatRepositionCache[VesselID];
            }
          }
        } else if (AtDock && pendingReposition) {
          const maxSeconds = (routeFTData[pendingReposition.route]?.defaultCrossingSeconds || 0) *
            MAX_REPOSITION_CROSSING_FACTOR;
          const fromPort = ['portWN', 'portES'].find((candidatePort) => {
            return routeFTData[pendingReposition.route].portData[candidatePort].TerminalID === pendingReposition.from;
          });
          const crossingSeconds = epochTimeStamp - pendingReposition.left;
          if (DepartingTerminalID === pendingReposition.to && fromPort && epochTimeStamp &&
              crossingSeconds > 0 && (!maxSeconds || crossingSeconds <= maxSeconds)) {
            recordRepositionMove(getPortDelayCacheKey(pendingReposition.route, fromPort), {
              boat: VesselID,
              vesselPosition: pendingReposition.vesselPosition ?? vesselPositionNumber,
              from: pendingReposition.from,
              to: pendingReposition.to,
              left: pendingReposition.left,
              arrived: epochTimeStamp,
            }, epochTimeStamp);
          }
          delete boatRepositionCache[VesselID];
        }
        vesselDockStateCache[VesselID] = {
          atDock: AtDock,
          terminal: DepartingTerminalID,
          arrivingTerminalID: ArrivingTerminalID,
          route: routeAbbreviation,
          vesselPosition: vesselPositionNumber,
          time: epochTimeStamp,
        };
        let boatDelayAvg = getAverage(VesselName, delayEventTime);
        let portDelayAvg = getAverage(portKey, delayEventTime);
        let crossingTimeAvg = getAverage(
          getRouteVesselAverageKey(AVERAGE_METRICS.crossingTime, routeAbbreviation, VesselName),
          delayEventTime,
        );
        let boatStopTimerAvg = getAverage(
          getAverageKey(AVERAGE_METRICS.boatStopTimer, VesselName),
          delayEventTime,
        );
        let portStopTimerAvg = getAverage(
          getAverageKey(AVERAGE_METRICS.portStopTimer, portKey),
          delayEventTime,
        );
        if (departureTime && scheduledDeparture) {
          setBoatLastDepartureDelay(VesselName, boatDelay, departureTime);
        }
        const lastDepartureDelay = getBoatLastDepartureDelay(VesselName, delayEventTime);
        if (!AtDock && departureTime && scheduledDeparture && onDuty) {
          recordCompletedMetric(portLastDepartureDelayCache, portDelayCacheKey, boatDelay, departureTime);
        }
        if (AtDock) {
          if (
            epochTimeStamp &&
            boatStopArrivalCache[VesselName]?.sailingDayId !== getSailingDayId(epochTimeStamp)
          ) {
            delete boatStopArrivalCache[VesselName];
          }
          // A docked vessel seen at process start may have been idle overnight;
          // treat it as a stop for LastStop timing, but not as a turnaround sample.
          if (!boatStopArrivalCache[VesselName] && epochTimeStamp) {
            boatStopArrivalCache[VesselName] = {
              eventTime: epochTimeStamp,
              portKey: portDelayCacheKey,
              sailingDayId: getSailingDayId(epochTimeStamp),
              eligibleForAverage: false,
            };
          }
          const departureCandidateKey = getPortDelayCacheKey(routeAbbreviation, departingPort);
          if (epochScheduledDeparture && (
            !activeScheduledDepartureCandidates[departureCandidateKey] ||
            epochScheduledDeparture < activeScheduledDepartureCandidates[departureCandidateKey]
          )) {
            activeScheduledDepartureCandidates[departureCandidateKey] = epochScheduledDeparture;
          }

          let completedDepartureTime = null;
          if (boatDepartureCache[VesselName]) {
            const departureCache = boatDepartureCache[VesselName];
            const departureTime = typeof departureCache === 'number' ?
              departureCache :
              departureCache.leftDock;
            completedDepartureTime = departureTime;
            const crossingTime = epochTimeStamp - departureTime;
            const crossingRouteAbbreviation = departureCache.routeAbbreviation || routeAbbreviation;
            if (isPlausibleCrossingSeconds(crossingRouteAbbreviation, crossingTime)) {
              crossingTimeAvg = updateAverage(
                getRouteVesselAverageKey(AVERAGE_METRICS.crossingTime, crossingRouteAbbreviation, VesselName),
                crossingTime,
                epochTimeStamp,
              );
              addCrossingSample(
                  getRouteVesselAverageKey(AVERAGE_METRICS.crossingTime, crossingRouteAbbreviation, VesselName),
                  crossingTime,
                  epochTimeStamp,
              );
              if (departureCache.portDelayCacheKey && departureCache.scheduledDeparture) {
                recordSailingCrossingTime(
                    departureCache.portDelayCacheKey,
                    departureCache.scheduledDeparture,
                    crossingTime,
                    epochTimeStamp,
                );
              }
            } else {
              logger.debug(
                  `Ignoring implausible crossing time for ${VesselName} on ${crossingRouteAbbreviation}: ` +
                  `${crossingTime}s`,
              );
            }
            boatDepartureCache[VesselName] = null;
          }
          // Only an observed sailing arriving during this same service day can
          // start a stop-time average sample.
          if (completedDepartureTime && epochTimeStamp) {
            const arrivalSailingDayId = getSailingDayId(epochTimeStamp);
            boatStopArrivalCache[VesselName] = {
              eventTime: epochTimeStamp,
              portKey: portDelayCacheKey,
              sailingDayId: arrivalSailingDayId,
              eligibleForAverage: getSailingDayId(completedDepartureTime) === arrivalSailingDayId,
            };
          }
          if (boatArrivalCache[VesselName]) {
            timeAtDock = getCurrentEpochSeconds() - boatArrivalCache[VesselName]
          } else {
            boatArrivalCache[VesselName] = epochTimeStamp;
          }
          boatObservedLeftDockCache[VesselName] = null;
        } else {
          const arrival = boatStopArrivalCache[VesselName];
          if (arrival && arrival.portKey === portDelayCacheKey && effectiveLeftDock >= arrival.eventTime) {
            const stopSeconds = effectiveLeftDock - arrival.eventTime;
            recordCompletedMetric(boatLastStopCache, VesselName, stopSeconds, effectiveLeftDock);
            if (onDuty) {
              recordCompletedMetric(portLastStopCache, portDelayCacheKey, stopSeconds, effectiveLeftDock);
            }
            // Stop averages describe same-day turnarounds, not overnight layovers
            // or the initial docked interval before a vessel's first sailing.
            if (
              arrival.eligibleForAverage &&
              arrival.sailingDayId === getSailingDayId(effectiveLeftDock) &&
              onDuty
            ) {
              boatStopTimerAvg = updateAverage(
                getAverageKey(AVERAGE_METRICS.boatStopTimer, VesselName),
                stopSeconds,
                effectiveLeftDock,
              );
              portStopTimerAvg = updateAverage(
                getAverageKey(AVERAGE_METRICS.portStopTimer, portKey),
                stopSeconds,
                effectiveLeftDock,
              );
            }
          }
          delete boatStopArrivalCache[VesselName];
          // Logged once the departure time is known, against the bound sailing.
          if (scheduledDeparture && departureTime) {
            recordSailingDepartureDelay(
                portDelayCacheKey,
                scheduledDeparture,
                boatDelay,
                vesselPositionNumber,
                departureTime,
            );
          }

          // if not at the dock, see if there is a value in the cache, which indicates the boat just left.
          if (boatArrivalCache[VesselName]) {
            // boat just left the dock, update the average departure delay for the boat and the port
            boatDelayAvg = updateAverage(VesselName, boatDelay, delayEventTime);
            portDelayAvg = updateAverage(portKey, boatDelay, delayEventTime);
          }
          boatArrivalCache[VesselName] = null;
          if (epochLeftDock || observedLeftDock) {
            boatDepartureCache[VesselName] = {
              leftDock: epochLeftDock || observedLeftDock,
              routeAbbreviation,
              scheduledDeparture,
              portDelayCacheKey,
              vesselPosition: vesselPositionNumber,
            };
          }
        }

        // Set boatData, but only if the position number is not null.
        if (vesselPositionNumber) {
          targetRoute['boatData'][`boat${vesselPositionNumber}`] = {
            'VesselPosition': VesselPositionNum,
            'VesselName': VesselName,
            'InService': InService,
            'OnDuty': onDuty,
            'Progress': boatProgress,
            'Latitude': Latitude,
            'Longitude': Longitude,
            'CrossingTimeAverage': crossingTimeAvg,
            'CrossingTimeWeekAverage': getWeekCrossingSeconds(routeAbbreviation, VesselName, delayEventTime),
            'Direction': direction,
            'DepartingTerminalName': DepartingTerminalName,
            'DepartingTerminalAbbrev': DepartingTerminalAbbrev,
            'ArrivingTerminalName': ArrivingTerminalName,
            'ArrivingTerminalAbbrev': ArrivingTerminalAbbrev,
            'AtDock': AtDock,
            'ArrivedDock': boatArrivalCache[VesselName] || null,
            'StopTimer': timeAtDock,
            'StopTimerAverage': boatStopTimerAvg,
            'LastStop': getCompletedMetric(boatLastStopCache, VesselName, delayEventTime),
            // 0 when there's no sailing: app builds before 60abf50 can't read null
            // here. Switch to null (as LeftDock and ETA) once they've updated.
            'ScheduledDeparture': scheduledDeparture,
            'OffSchedule': !scheduledDeparture,
            // Unknown times are null, not 0 (1970).
            'LeftDock': epochLeftDock || null,
            'ObservedLeftDock': observedLeftDock,
            'DepartureDelay': boatDelay,
            'LastDepartureDelay': lastDepartureDelay,
            'DepartureDelayAverage': boatDelayAvg,
            'ETA': epochEta || null,
            'EstimatedETA': estimatedEta,
            'ArrivalDelay': arrivalDelay,
            'ArrivalTimeMinus' : arrivalTimeEta,
            'Speed': Speed,
            'Heading': Heading,
            'MMSI': Mmsi,
            'PositionUpdated': epochTimeStamp,
          };
        }
        
        // if a boat is not on duty, we do not want to update the port data from that boat's data
        if( !onDuty ) {
          // logger.debug(VesselName + 'is out of service, skipping port updates.');
          continue;
        }

        updatePortDelayCandidate(
          portDelayCandidates,
          routeAbbreviation,
          departingPort,
          boatDelay,
          AtDock,
          departureTime,
          epochTimeStamp,
        );

        /**
         * Sometimes two boats on the same route will have the same departingPort and arrivingPort. In this case, we need to be careful setting
         * the port data. For the departing port, we keep the data if we haven't updated that port already or if the current boat is at dock 
         * (assuming only one boat can be at dock). For the arrival port, we keep the smaller of the two ETA's provided the current is not zero 
         * (which means we do not have an ETA set).
         */
        let routeDirKey = routeAbbreviation + direction;
        if (!routeDirCache[routeDirKey]) {
          targetRoute['portData'][departingPort].BoatAtDock =  AtDock;
          targetRoute['portData'][departingPort].PortStopTimer = timeAtDock;
          targetRoute['portData'][departingPort].PortStopTimerAverage = portStopTimerAvg;
          portArrivalSecondsCache[routeDirKey] = arrivalTimeEta;
          targetRoute['portData'][arrivingPort].PortETA = computedArrivalEta;
          routeDirCache[routeDirKey] = true;
        } else {
          if (AtDock) {
            targetRoute['portData'][departingPort].BoatAtDock =  AtDock;
            targetRoute['portData'][departingPort].PortStopTimer = timeAtDock;
            targetRoute['portData'][departingPort].PortStopTimerAverage = portStopTimerAvg;
          }
          if ((arrivalTimeEta > 0) && (arrivalTimeEta < portArrivalSecondsCache[routeDirKey])) {
            portArrivalSecondsCache[routeDirKey] = arrivalTimeEta;
            targetRoute['portData'][arrivingPort].PortETA = computedArrivalEta;
          }
        }
        // it is oaky to update the average since this is kept unchanged until a boat leaves the port.
        targetRoute['portData'][departingPort].PortDepartureDelayAverage = portDelayAvg;
      }
    }

    for (const routeAbbreviation in updatedFerryTempoData) {
      for (const portKey of ['portWN', 'portES']) {
        const cacheKey = getPortDelayCacheKey(routeAbbreviation, portKey);
        if (portDelayCandidates[cacheKey]) {
          portDepartureDelayCache[cacheKey] = {
            boatDelay: portDelayCandidates[cacheKey].boatDelay,
            sailingDayId: getSailingDayId(portDelayCandidates[cacheKey].eventTime),
          };
        }
        const metricTime = latestEventTime || getCurrentEpochSeconds();
        const portRecord = updatedFerryTempoData[routeAbbreviation].portData[portKey];
        portRecord.PortLastStop = getCompletedMetric(portLastStopCache, cacheKey, metricTime);
        portRecord.PortLastDepartureDelay = getCompletedMetric(portLastDepartureDelayCache, cacheKey, metricTime);
        const cachedPortDelay = getPortDelayCacheValue(cacheKey, metricTime);
        if (cachedPortDelay !== null) {
          updatedFerryTempoData[routeAbbreviation]['portData'][portKey].PortDepartureDelay = cachedPortDelay;
        }
      }
    }

    recordCancelledSailings(
        updatedFerryTempoData,
        terminalSailingSpaceData,
        latestEventTime || getCurrentEpochSeconds(),
    );
    applyScheduleData(
        updatedFerryTempoData,
        scheduleData,
        latestEventTime || getCurrentEpochSeconds(),
        activeScheduledDepartureCandidates,
        scheduleAssignments,
        arrivingBoats,
    );
    for (const routeAbbreviation in updatedFerryTempoData) {
      for (const portKey of ['portWN', 'portES']) {
        const portData = updatedFerryTempoData[routeAbbreviation]['portData'][portKey];
        const scheduleList = scheduleAssignments[getPortDelayCacheKey(routeAbbreviation, portKey)] || [];
        portData.PortSailingLog = getSailingLog(
            getPortDelayCacheKey(routeAbbreviation, portKey),
            scheduleList,
            latestEventTime || getCurrentEpochSeconds(),
        );
        portData.PortSailingStates = getSailingStates(
            getPortDelayCacheKey(routeAbbreviation, portKey),
            scheduleList,
            latestEventTime || getCurrentEpochSeconds(),
            routeFTData[routeAbbreviation]?.defaultCrossingSeconds || 0,
        );
        portData.PortVesselEvents = getVesselEvents(
            getPortDelayCacheKey(routeAbbreviation, portKey),
            latestEventTime || getCurrentEpochSeconds(),
        );
        portData.PortRepositionLog = getRepositionLog(
            getPortDelayCacheKey(routeAbbreviation, portKey),
            latestEventTime || getCurrentEpochSeconds(),
        );
      }
    }
    applyScheduleAlertData(updatedFerryTempoData, scheduleAlertData);
    applyTerminalBulletinData(updatedFerryTempoData, terminalBulletinData);
    applyTerminalLocationData(updatedFerryTempoData, terminalLocationData);
    applyTerminalSailingSpaceData(
        updatedFerryTempoData,
        terminalSailingSpaceData,
        latestEventTime || getCurrentEpochSeconds(),
    );
    movePortDiagnosticFieldsToBottom(updatedFerryTempoData);

    return updatedFerryTempoData;
  },
};

/**
 * Debugs the progress calculation along a route based on the provided direction and position.
 * This function selects the appropriate route points based on the given direction, calculates
 * the progress of the given position along the route, and returns debugging information including
 * the used route points, calculated progress, and the direction.
 *
 * @param {string} routeId - The identifier of the route within the `routePositionData` object.
 * @param {'WN' | string} direction - The direction of travel along the route. 'WN' indicates reverse direction.
 * @param {Array<number>} position - The current position for which progress needs to be calculated,
 *  as an array [latitude, longitude].
 * @return {Object} An object containing the stringified route points used for the calculation,
 *  the calculated progress percentage, and the direction.
 *  The structure is: { routePoints: string, progress: number, direction: string }.
 */
// Completed-departure metrics (last delay and stop per boat and port), each tagged with its sailing day,
// saved across restarts by StatePersistence. Also when each docked boat arrived: without it, a restart
// took the first sight of every docked boat for its arrival (1 December 2026: Walla Walla, docked at
// Kingston, read as 14 minutes late, so its 7:00 from Edmonds was projected 7:06).
const persistedMetricCaches = {
  boatArrivalCache,
  boatLastDepartureDelayCache,
  boatLastStopCache,
  portLastStopCache,
  portLastDepartureDelayCache,
  boatStopArrivalCache,
};

/**
 * The completed-departure metric caches, as plain JSON-safe data.
 * @return {object} Serializable state.
 */
export function exportCompletedMetrics() {
  return Object.fromEntries(Object.entries(persistedMetricCaches).map(([name, cache]) => [name, {...cache}]));
}

/**
 * Restore caches saved by exportCompletedMetrics. Entries from an earlier sailing day are ignored on read.
 * @param {object} state - Saved state.
 */
export function importCompletedMetrics(state) {
  if (!state || typeof state !== 'object') return;
  for (const [name, cache] of Object.entries(persistedMetricCaches)) {
    const saved = state[name];
    if (saved && typeof saved === 'object') {
      Object.assign(cache, saved);
    }
  }
}

export function debugProgress(routeId, direction, position) {
  const routePoints = direction === 'WN' ? routePositionData[routeId].toReversed() : routePositionData[routeId];

  const progress = getProgress(routePoints, position);

  return {routePoints, progress};
}
