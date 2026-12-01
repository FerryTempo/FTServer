/**
 * The other systems' processing pass, kept apart from WSF's: WSF's data is processed exactly as before the
 * systems existed, then this runs the systems' boats and schedules through their own processFerryData pass
 * and merges only their routes in. If anything here fails, WSF's update goes ahead regardless and the
 * systems' routes keep their last good data.
 */
import {systemRoutes} from '../../data/systems/SystemRoutes.js';
import {applyScheduleRuns, applySystemAlerts, buildSystemData} from './SystemVessels.js';

let failing = false;

/**
 * Merge the systems' routes into a processed WSF update.
 * @param {object} ferryTempoData - WSF's processed data (its system routes are replaced).
 * @param {object|null} previousData - The last snapshot's data, for the systems' routes on failure.
 * @param {number} now - Epoch seconds.
 * @param {Function} processFerryData - (vessels, schedules) => processed data (FerryTempo.processFerryData).
 * @param {object} logger - Logger.
 * @return {Array} The systems' vessel records (for the debug views), empty on failure.
 */
export function mergeSystemPass(ferryTempoData, previousData, now, processFerryData, logger) {
  try {
    const {vessels, schedules} = buildSystemData(now);
    const systemData = processFerryData(vessels, schedules);
    for (const routeId of Object.keys(systemRoutes)) {
      ferryTempoData[routeId] = systemData[routeId];
    }
    applyScheduleRuns(ferryTempoData, now);
    applySystemAlerts(ferryTempoData, now);
    if (failing) logger.info('Other systems\' update is back.');
    failing = false;
    return vessels;
  } catch (error) {
    // Log once per outage: this runs every 5 seconds.
    if (!failing) logger.error(`Other systems' update failed (WSF unaffected): ${error?.stack || error}`);
    failing = true;
    for (const routeId of Object.keys(systemRoutes)) {
      if (previousData?.[routeId]) ferryTempoData[routeId] = previousData[routeId];
    }
    return [];
  }
}
