/**
 * Utils.js
 * ============
 * Collection of utilities used by the FTServer application
 */
import Logger from './Logger.js';
import StorageManager from './StorageManager.js';
import routeFTData from '../data/RouteFTData.js';
import routePositionData from '../data/RoutePositionData.js';
import boatData from '../data/BoatData.js';
import { getSeasonStart } from './Seasons.js';

const logger = new Logger();
const storage = new StorageManager();
const DEFAULT_BOAT_SLOTS = 2;

/**
 * Converts time value from WSDOT format to seconds from the current time.
 * Returns number of seconds either positive (future) or negative (past).
 * @param {string} dateString WSDOT format date in the format "/Date({epoch}-{timezone offset})/"
 * @return {number} seconds from now
 */
export function getSecondsFromNow(dateString) {
  if (!dateString) return 0;

  // Extract dateString as epoch integer
  const epoch = getEpochSecondsFromWSDOT(dateString);

  // Subtract the dateString date from the current date/time.
  const secondsFromNow = Math.round((new Date(epoch) - (new Date() / 1000)));

  return secondsFromNow;
}

/**
 * Converts the WSDOT-provided "/Date({epoch}-{timezone offset})/" string to an epoch seconds value.
 * @param {string} WSDOTDate
 * @return {number} Epoch value of WSDOTDate value in seconds
 */
export function getEpochSecondsFromWSDOT(WSDOTDate) {
  if (!WSDOTDate) return 0;

  // Use a regular expression to test if the format matches what we expect "/Date(1713305248000-0700)/"
  if (!/^\/Date\(\d+[-+]\d{4}\)\//.test(WSDOTDate)) {
    logger.error('Invalid WSDOTDate format received: ' + WSDOTDate);
    return 0;
  }

  const match = WSDOTDate.match(/^\/Date\((\d+)([-+]\d{4})\)\//);
  return parseInt(match[1]) / 1000;
}

/**
 * Gets the current epoch time in seconds.
 * @return {number} The current epoch time in seconds.
 */
export function getCurrentEpochSeconds() {
  return Math.floor(Date.now() / 1000);
}

/**
 * Internal function to pad a single integer with a leading zero if it is less than 10
 * @param {} n 
 * @returns 
 */
function pad(n) {return n<10 ? '0'+n : n}

/** 
 * Return the provided epoch time value into a string for use in logging and debugging
 * @return {string} The input epoch time converted to human readable format
 */
export function getHumanDateFromEpochSeconds(epochSec) {
  let epochTime = epochSec * 1000;
  let d = new Date(epochTime);
  let dash = '-';
  let colon = ':';
  return d.getFullYear() + dash +
  pad(d.getMonth()+1) + dash +
  pad(d.getDate()) + ' ' +
  pad(d.getHours()) + colon +
  pad(d.getMinutes()) + colon +
  pad(d.getSeconds());
}

/**
 * Return the time from the input epoch time value in the format HH:MM
 * @param {number} epochSec - The epoch time in seconds
 * @param {string|number} timeZoneOrOffset - IANA timezone name or legacy UTC offset
 * @return {string} - The time in HH:MM format
 */
export function getTimeFromEpochSeconds(epochSec, timeZoneOrOffset) {
  let epochTime = epochSec * 1000;

  if (typeof timeZoneOrOffset === 'number') {
    // Legacy support for existing fixed-offset callers/tests.
    let d = new Date(epochTime);
    let utcHours = d.getUTCHours();
    let utcMinutes = d.getUTCMinutes();
    let localHours = utcHours + timeZoneOrOffset;

    if (localHours >= 24) {
      localHours -= 24;
    } else if (localHours < 0) {
      localHours += 24;
    }

    return pad(localHours) + ':' + pad(utcMinutes);
  }

  return new Intl.DateTimeFormat('en-US', {
    timeZone: timeZoneOrOffset,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(epochTime));
}


// The local calendar date, e.g. "2024-06-20".
function getLocalDate(date, timeZone) {
  return new Intl.DateTimeFormat('en-CA', {timeZone, year: 'numeric', month: '2-digit', day: '2-digit'}).format(date);
}

function isOnDateOf(epochSec, timeZone, seasons) {
  const date = new Date(epochSec * 1000);
  const localDate = getLocalDate(date, timeZone);
  const year = Number(localDate.slice(0, 4));
  return seasons.some((season) => getLocalDate(getSeasonStart(year, season), timeZone) === localDate);
}

/** 
 * Determine if the input epoch time is on the local date of a solstice
 * @param {number} epochSec - The epoch time in seconds
 * @param {string} timeZone - IANA timezone name
 * @return {boolean} - True if the epoch time is a solstice, false otherwise
 */
export function isSolstice(epochSec, timeZone = 'America/Los_Angeles') {
  return isOnDateOf(epochSec, timeZone, ['june', 'december']);
}

/**
 * Determine if the input epoch time is on the local date of an equinox
 * @param {number} epochSec - The epoch time in seconds
 * @param {string} timeZone - IANA timezone name
 * @return {boolean} - True if the epoch time is a equinox, false otherwise
 */
export function isEquinox(epochSec, timeZone = 'America/Los_Angeles') {
  return isOnDateOf(epochSec, timeZone, ['march', 'september']);
}

/**
 * Calculates the percentage of progress along a route for a given location.
 *
 * @param {Array} routeData - Array of GPS coordinates representing the route.
 * @param {Array} currentLocation - GPS coordinate representing the current location.
 * @return {number} - The percentage of progress along the route for the current location.
 * @throws {Error} - Throws an error if the route has fewer than two coordinates.
 */
export function getProgress(routeData, currentLocation) {
  if (routeData.length < 2) throw new Error('Route must consist of at least two coordinates.');

  // Calculate the total distance of the route
  let totalDistance = 0;
  routeData.reduce((prev, curr) => {
    totalDistance += calculateDistance(prev, curr);
    return curr;
  });

  let minDistanceToRoute = Infinity;
  let accumulatedDistance = 0;
  let progressDistance = 0;

  // Find the closest route point to the current position, and distance to that segment
  for (let i = 1; i < routeData.length; i++) {
    const segmentStart = routeData[i - 1];
    const segmentEnd = routeData[i];
    const segmentDistance = calculateDistance(segmentStart, segmentEnd);
    const closestPoint = findNearestPointOnSegmentToLocation(segmentStart, segmentEnd, currentLocation);
    const distanceToSegment = calculateDistance(closestPoint, currentLocation);

    if (distanceToSegment < minDistanceToRoute) {
      minDistanceToRoute = distanceToSegment;
      progressDistance = accumulatedDistance + calculateDistance(segmentStart, closestPoint);
    }

    accumulatedDistance += segmentDistance;
  }

  // Calculate progress as a percentage of the total route distance
  return (progressDistance / totalDistance);
}

/**
 * Finds the nearest point on a given line segment to a specified location.
 * This function calculates the projection of the point onto the line segment,
 * clamping it to the segment's endpoints if it falls outside the segment.
 *
 * @param {Array<number>} segmentStart - The start point of the segment as an array [x, y].
 * @param {Array<number>} segmentEnd - The end point of the segment as an array [x, y].
 * @param {Array<number>} location - The point for which the nearest point on the segment is sought, as an array [x, y].
 * @return {Array<number>} The nearest point on the segment to the given location, as an array [x, y].
 */
function findNearestPointOnSegmentToLocation(segmentStart, segmentEnd, location) {
  const atob = { x: segmentEnd[0] - segmentStart[0], y: segmentEnd[1] - segmentStart[1] };
  const atop = { x: location[0] - segmentStart[0], y: location[1] - segmentStart[1] };
  const len = atob.x * atob.x + atob.y * atob.y;
  const dot = atop.x * atob.x + atop.y * atob.y;
  const t = Math.min(1, Math.max(0, dot / len));
  return [segmentStart[0] + atob.x * t, segmentStart[1] + atob.y * t];
}

/**
 * Calculates the distance between two GPS coordinates using the Haversine formula.
 *
 * @param {Array} coord1 - The first GPS coordinate.
 * @param {Array} coord2 - The second GPS coordinate.
 * @return {number} - The distance between the two coordinates in kilometers.
 */
export function calculateDistance(coord1, coord2) {
  // Convert latitude and longitude degrees to radians
  const toRadians = (deg) => deg * (Math.PI / 180);

  const R = 6371; // Radius of the Earth in kilometers
  const dLat = toRadians(coord2[0] - coord1[0]);
  const dLon = toRadians(coord2[1] - coord1[1]);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(coord1[0])) *
    Math.cos(toRadians(coord2[0])) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  const distance = R * c; // Distance in kilometers

  return distance;
}

/**
 * Return the WSF sailing day key for an epoch timestamp. Departures between
 * midnight and 2:59:59am are treated as part of the previous service day.
 * @param {number} epochSeconds - Event time in epoch seconds.
 * @return {string} Sailing day key in YYYY-MM-DD format.
 */
export function getSailingDayId(epochSeconds = getCurrentEpochSeconds()) {
  return storage.getSailingDayId(epochSeconds);
}

/**
 * The day's stored averages and sailing logs, for saving across restarts.
 * @return {object} Serializable state.
 */
export function exportStorageState() {
  return storage.exportState();
}

/**
 * Restore averages and sailing logs saved by exportStorageState.
 * @param {object} state - Saved state.
 */
export function importStorageState(state) {
  storage.importState(state);
}

/**
 * Updates the average calculation for the input key which can be a boat or a port on a route. 
 * Leverages the StorageManager to keep average data for the current server process.
 * @param key Boat or port that is being updated.
 * @param value Current value of the departure delay to use for updating average.
 * @param epochSeconds Event time used to assign the delay to a WSF sailing day.
 * @return the updated average delay time.
 */
export function updateAverage(key, value, epochSeconds = getCurrentEpochSeconds()) {
  let count = 1;
  let totalDelay = value;

  let delay = storage.getDelay(key, epochSeconds);

  if (delay) {
    count = delay['count'];
    totalDelay = delay['totalDelay'] + value;
    count++;
  } else {
    delay = {};
  }

  const average = Math.trunc(totalDelay / count);
  delay['average'] = average;
  delay['count'] = count;
  delay['totalDelay'] = totalDelay;
  storage.setDelay(key, delay, epochSeconds);
  logger.debug("Updated average departure delay for: " + key + " to: " + JSON.stringify(delay));
  return average;
}   

/** 
 * Get the average value from storage for the input key
 */
export function getAverage(key, epochSeconds = getCurrentEpochSeconds()) {
  const delay = storage.getDelay(key, epochSeconds);
  if (delay) {
    return delay['average'];
  } else {
    return 0;
  }
}

export function getAverageStats(key, epochSeconds = getCurrentEpochSeconds()) {
  return storage.getDelay(key, epochSeconds) || null;
}

/**
 * Record a completed crossing time in the multi-day history behind the estimated ETA.
 * @param key Boat-on-route identifier.
 * @param seconds Crossing time in seconds.
 * @param epochSeconds Arrival time.
 */
export function addCrossingSample(key, seconds, epochSeconds = getCurrentEpochSeconds()) {
  storage.addCrossingSample(key, seconds, epochSeconds);
}

/**
 * The average crossing time over the last seven sailing days.
 * @param key Boat-on-route identifier.
 * @param epochSeconds Current time.
 * @return {{average: number, count: number}|null} Average and sample count, or null with no samples.
 */
export function getCrossingHistory(key, epochSeconds = getCurrentEpochSeconds()) {
  return storage.getCrossingHistory(key, epochSeconds);
}

/**
 * Record the observed delay for a scheduled departure in a port's current sailing-day log.
 * @param key Port log identifier.
 * @param scheduledDeparture Scheduled departure epoch seconds.
 * @param departureDelay Departure delay in seconds.
 * @param vesselPosition Vessel position number for the sailing.
 * @param epochSeconds Event time used to scope data to a WSF sailing day.
 */
export function recordSailingDepartureDelay(
    key,
    scheduledDeparture,
    departureDelay,
    vesselPosition = null,
    epochSeconds = getCurrentEpochSeconds(),
) {
  storage.setSailingDepartureDelay(key, scheduledDeparture, departureDelay, vesselPosition, epochSeconds);
}

/**
 * Record the observed crossing time for a scheduled departure in a port's current sailing-day log.
 * @param key Port log identifier.
 * @param scheduledDeparture Scheduled departure epoch seconds.
 * @param crossingTime Crossing time in seconds.
 * @param epochSeconds Event time used to scope data to a WSF sailing day.
 */
export function recordSailingCrossingTime(
    key,
    scheduledDeparture,
    crossingTime,
    epochSeconds = getCurrentEpochSeconds(),
) {
  storage.setSailingCrossingTime(key, scheduledDeparture, crossingTime, epochSeconds);
}

/**
 * Record that WSF cancelled a scheduled departure from a port, for the sailing day.
 * @param key Port log identifier.
 * @param scheduledDeparture Scheduled departure epoch seconds.
 * @param epochSeconds Event time used to scope data to a WSF sailing day.
 */
export function recordSailingCancelled(key, scheduledDeparture, epochSeconds = getCurrentEpochSeconds()) {
  storage.setSailingCancelled(key, scheduledDeparture, epochSeconds);
}

/**
 * Cancelled scheduled departures in a port's current sailing day.
 * @param key Port log identifier.
 * @param epochSeconds Event time used to scope data to a WSF sailing day.
 * @return {Set<number>} Cancelled scheduled departures.
 */
export function getCancelledSailings(key, epochSeconds = getCurrentEpochSeconds()) {
  return storage.getCancelledSailings(key, epochSeconds);
}

/**
 * Get a port's current sailing-day departure log.
 * @param key Port log identifier.
 * @param scheduleList Scheduled departures for the port.
 * @param epochSeconds Event time used to scope data to a WSF sailing day.
 * @return {Array} Current sailing log entries.
 */
export function getSailingLog(key, scheduleList = [], epochSeconds = getCurrentEpochSeconds()) {
  return storage.getSailingLog(key, scheduleList, epochSeconds);
}

export function getSailingStates(
    key,
    scheduleList = [],
    epochSeconds = getCurrentEpochSeconds(),
    scheduledCrossingSeconds = 0,
) {
  return storage.getSailingStates(key, scheduleList, epochSeconds, scheduledCrossingSeconds);
}

export function recordSailingState(key, scheduledDeparture, state, actualDeparture, vesselId, epochSeconds) {
  storage.setSailingState(key, scheduledDeparture, state, actualDeparture, vesselId, epochSeconds);
}

export function recordVesselEvent(key, event, epochSeconds) {
  storage.recordVesselEvent(key, event, epochSeconds);
}

export function getVesselEvents(key, epochSeconds = getCurrentEpochSeconds()) {
  return storage.getVesselEvents(key, epochSeconds);
}

export function recordRepositionMove(key, move, epochSeconds) {
  storage.recordRepositionMove(key, move, epochSeconds);
}

export function getRepositionLog(key, epochSeconds = getCurrentEpochSeconds()) {
  return storage.getRepositionLog(key, epochSeconds);
}

/**
 * Compute the route from the arrival and destination port data.
 * @param DepartingTerminalName
 * @param ArrivingTerminalName
 * @return route abbreviation or null if a route cannot be determined.
 */
export function getRouteFromTerminals(DepartingTerminalName, ArrivingTerminalName) {
  let route = null;

  if (DepartingTerminalName && ArrivingTerminalName) {
    for (const routeAbbreviation in routeFTData) {
      if ((routeFTData[routeAbbreviation]['portData']['portES']['TerminalName'] == DepartingTerminalName &&
        routeFTData[routeAbbreviation]['portData']['portWN']['TerminalName'] == ArrivingTerminalName) ||
        (routeFTData[routeAbbreviation]['portData']['portWN']['TerminalName'] == DepartingTerminalName &&
          routeFTData[routeAbbreviation]['portData']['portES']['TerminalName'] == ArrivingTerminalName)) {
        route = routeAbbreviation;
        break;
      }
    }
  }
  return route;
}

function getRouteBoatSlotCount(routeId) {
  return routeFTData[routeId]?.maxBoatSlots || DEFAULT_BOAT_SLOTS;
}

function getRouteBoatIds(routeId, ferryTempBoatData = {}, aisBoatData = {}) {
  const boatIds = new Set();
  const routeBoatSlotCount = getRouteBoatSlotCount(routeId);
  for (let position = 1; position <= routeBoatSlotCount; position++) {
    boatIds.add(`boat${position}`);
  }
  for (const boatId of Object.keys(ferryTempBoatData)) {
    if (/^boat\d+$/.test(boatId)) {
      boatIds.add(boatId);
    }
  }
  for (const boatId of Object.keys(aisBoatData)) {
    if (/^boat\d+$/.test(boatId)) {
      boatIds.add(boatId);
    }
  }
  return Array.from(boatIds).sort((first, second) => {
    return Number(first.replace('boat', '')) - Number(second.replace('boat', ''));
  });
}

function findBoatByMMSI(boatIds, boatData, mmsi) {
  return boatIds.find((boatId) => boatData[boatId]?.MMSI === mmsi);
}

/**
 * Compare the Ferry Tempo data retrived from WSDOT with the data we recieved
 * from the AIS server. Print out the deltas. As part of this process, we look 
 * at the route assignments and the boat position assignments and, if they do 
 * not match with the FTServer data, then we return true to let the caller
 * know that we need to update AIS data.
 * @param {object} ferryTempoData - The data from WSDOT
 * @param {object} aisData - The data from the AIS server
 * @return true if the AIS shipp assignments need to be updated
 */
export function compareAISData(ferryTempoData, aisData) {
  let updatedBoatAssignments = {};
  for (const routeId in ferryTempoData) {
    let updateNeeded = false;
    const ferryTempBoatData = ferryTempoData[routeId]?.boatData || {};
    const aisBoatData = aisData[routeId]?.boatData || {};
    logger.debug(`Comparing route: ${routeId}`);

    const boatIds = getRouteBoatIds(routeId, ferryTempBoatData, aisBoatData);
    let ftCount = 0;
    let aisCount = 0;
    for (const boatId of boatIds) {
      if (ferryTempBoatData.hasOwnProperty(boatId)) {
        ftCount++;
      }
      if (aisBoatData.hasOwnProperty(boatId)) {
        aisCount++;
      }
    }
    if (ftCount !== aisCount) {
      updateNeeded = true;
      logger.info(`Boat count mismatch for route: ${routeId}. FT: ${ftCount}, AIS: ${aisCount}`);
    }
    if (aisCount === 0) {
      updatedBoatAssignments[routeId] = getBoatsOnRoute(ferryTempBoatData);
      logger.info(`No AIS boat data for route: ${routeId}`);
      continue;
    }
    try {
      for (const boatId of boatIds) {
        if (!ferryTempBoatData.hasOwnProperty(boatId)) {
          continue;
        }

        const ferryTempoBoat = ferryTempBoatData[boatId];
        const matchingAisBoatId = findBoatByMMSI(boatIds, aisBoatData, ferryTempoBoat.MMSI);
        if (!matchingAisBoatId) {
          updateNeeded = true;
          continue;
        }

        if (matchingAisBoatId !== boatId) {
          updateNeeded = true;
        }
        compareBoats(ferryTempoBoat, aisBoatData[matchingAisBoatId]);
      }
      if (updateNeeded) {
        updatedBoatAssignments[routeId] = getBoatsOnRoute(ferryTempBoatData);
      }
    } catch (error) {
      logger.error(`Error comparing boats for route: ${routeId}.`);
      logger.debug(`FT Data: ${JSON.stringify(ferryTempBoatData)}`);
      logger.debug(`AIS Data: ${JSON.stringify(aisBoatData)}`);
      logger.error(error);
      logger.debug(error.stack);
    }
  }
  return updatedBoatAssignments;
}

/**
 * Compare the data for two different boats.
 * @param {object} boat1 - The data for the first boat
 * @param {object} boat2 - The data for the second boat
 */
function compareBoats(boat1, boat2) {
  const ignoreKeys = [
    'ArrivalTimeMinus',
    'CrossingTimeAverage',
    'DepartureDelay',
    'DepartureDelayAverage',
    'ETA',
    'EstimatedETA',
    'ScheduledDeparture',
    'StopTimerAverage',
  ];
  const differences = {};
  
  for (let key in boat1) {
      if (ignoreKeys.includes(key)) {
          continue;
      }
      if (boat1.hasOwnProperty(key) && boat2.hasOwnProperty(key)) {
          if (boat1[key] !== boat2[key]) {
              differences[key] = {
                  'FT': boat1[key],
                  'AIS': boat2[key]
              };
          }
      } else {
          differences[key] = {
              'FT': boat1[key],
              'AIs': boat2[key] || "Key missing in AIS data"
          };
      }
  }
  
  for (let key in boat2) {
      if (!boat1.hasOwnProperty(key)) {
          differences[key] = {
              'FT': "Key missing in FerryTempo data",
              'AIS': boat2[key]
          };
      }
  }
  
  logger.debug("Differences between boats: " + JSON.stringify(differences));
  return;
}

/**
 * Get the boat assignment information out of the Ferry Tempo structure. This includes
 * the routes and positions for the specific boats. In order to keep the dataset small,
 * we just send a structure like the following:
 * {
 * "pt-cou": [{ "MMSI": 0,"Position": 1 }, { "MMSI": 0,"Position": 2 }],
 * "sea-br": [{ "MMSI": 0,"Position": 2 }],
 * 
 * @param {object} ferryTempoData - The data from WSDOT
 * @returns {object} - The boat assignment data
 */
export function getBoatAssignments(ferryTempoData) {
  const boatAssignments = {};
  for (const routeId in ferryTempoData) {
    boatAssignments[routeId] = getBoatsOnRoute(ferryTempoData[routeId]['boatData']);
  }
  return boatAssignments;
}

/**
 * Method to pull the boats on a given route and return them in a format
 * similar to the AIS assignment data to be used to update the AIS data.
 * @param {object} FTData - The data from WSDOT
 * @param {string} routeId - The route to get the boats for
 * @return {object} - The boat assignment data
 */
export function getBoatsOnRoute(boatData) {
  const boats = []

  for (const boatId in boatData) {
    boats.push({
      'MMSI': boatData[boatId]['MMSI'],
      'Position': boatData[boatId]['VesselPosition']
    });
  }
  return boats;
}
