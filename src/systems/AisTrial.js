/**
 * Listens for boats of ferries we may add, to see whether AIS can follow them: which reports (Class A or B) and
 * how often. Listen-only: nothing here reaches a route. Remove each boat when its ferry is decided.
 * MMSIs: VesselFinder, read 2026-12-01.
 */
export const trialBoats = [
  {name: 'Sammy J', mmsi: '367776410'}, // Treasure Island Ferry
  {name: 'Transistor', mmsi: '367693770'}, // Treasure Island Ferry (PropSF's other boat)
  {name: 'Angel Island', mmsi: '367002980'}, // Angel Island Tiburon Ferry
];

export const CLASS_B_TYPES = ['StandardClassBPositionReport', 'ExtendedClassBPositionReport'];
const KEPT = 500;
const SPACING_SECONDS = 60;

const trials = Object.fromEntries(trialBoats.map(({name, mmsi}) => [mmsi, {name, mmsi, counts: {}, latest: null, log: []}]));
const listeningSince = Math.floor(Date.now() / 1000);

/**
 * What an AIS message says about a trial boat.
 * @param {object} message - An aisstream.io message.
 * @return {object|null} Its report, or null if it isn't a trial boat's.
 */
export function trialReport(message) {
  const mmsi = String(message?.MetaData?.MMSI ?? '');
  if (!trials[mmsi]) return null;
  const type = ['PositionReport', ...CLASS_B_TYPES].find((name) => message.Message?.[name]);
  if (!type) return {mmsi, type: 'other'};
  const {Latitude: lat, Longitude: lon, Sog: speed, Valid: valid} = message.Message[type];
  const time = Date.parse(String(message.MetaData.time_utc || '').replace(' +0000 UTC', 'Z').replace(' ', 'T'));
  return {mmsi, type, lat, lon, speed, valid, shipName: String(message.MetaData.ShipName || '').trim(),
    time: Number.isFinite(time) ? Math.floor(time / 1000) : Math.floor(Date.now() / 1000)};
}

/** Keep a trial boat's report: every one is counted, and one a minute is logged. */
export function recordTrial({mmsi, type, ...report}) {
  const trial = trials[mmsi];
  trial.counts[type] = (trial.counts[type] || 0) + 1;
  if (report.lat === undefined) return;
  trial.latest = {type, ...report};
  if (report.time - (trial.log.at(-1)?.[0] ?? 0) < SPACING_SECONDS) return;
  trial.log.push([report.time, report.lat, report.lon, report.speed]);
  if (trial.log.length > KEPT) trial.log.shift();
}

/** For /debug/ais-trial: each log row is [time, lat, lon, speed]. A restart clears it. */
export function getTrials() {
  return {listeningSince, boats: Object.values(trials)};
}
