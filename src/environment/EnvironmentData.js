/**
 * Tides and sky for the app's Celestide, by the app's resource names (a route's `tideResource`, a system's
 * `skyResource`): built once per resource and year (Tides.js from NOAA, Sky.js computed), kept gzipped in
 * memory and on disk (STATE_DIR/environment, else data/environment), and served by
 * /api/v1/tides/:resource/:year and /api/v1/sky/:resource/:year.
 */
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import {buildTideYear} from './Tides.js';
import {computeSkyYear} from './Sky.js';

const PACIFIC = 'America/Los_Angeles';

/** NOAA stations by tide resource. */
export const tideStations = {
  'pt-cou': {id: '9444900', label: 'Port Townsend', timeZone: PACIFIC},
  'muk-cl': {id: '9447814', label: 'Glendale, Whidbey Island', timeZone: PACIFIC},
  'ed-king': {id: '9447427', label: 'Edmonds', timeZone: PACIFIC},
  'seattle': {id: '9447130', label: 'Seattle, WA', timeZone: PACIFIC},
  'sea-br': {id: '9445958', label: 'Bremerton, Sinclair Inlet, Port Orchard', timeZone: PACIFIC},
  'pd-tal': {id: '9446375', label: 'Tahlequah, Neil Pt., Dalco Passage, Vashon I.', timeZone: PACIFIC},
  'new-york': {id: '8518750', label: 'The Battery, NY', timeZone: 'America/New_York'},
  'san-francisco': {id: '9414290', label: 'San Francisco', timeZone: PACIFIC},
  'oakland': {id: '9414763', label: 'Oakland Berth 67', timeZone: PACIFIC},
  'alameda': {id: '9414750', label: 'Alameda', timeZone: PACIFIC},
  'richmond': {id: '9414863', label: 'Richmond', timeZone: PACIFIC},
  'mare-island': {id: '9415218', label: 'Mare Island', timeZone: PACIFIC},
  'oyster-point': {id: '9414392', label: 'Oyster Point Marina', timeZone: PACIFIC},
  'corte-madera': {id: '9414874', label: 'Corte Madera Creek', timeZone: PACIFIC},
  'sausalito': {id: '9414806', label: 'Sausalito', timeZone: PACIFIC},
  'point-chauncey': {id: '9414837', label: 'Point Chauncey', timeZone: PACIFIC},
  'angel-island': {id: '9414818', label: 'Angel Island, East Garrison', timeZone: PACIFIC},
};

/** Places by sky resource. */
export const skyPlaces = {
  'seattle': {label: 'Seattle, WA', latitude: 47.6062, longitude: -122.3321, timeZone: PACIFIC,
    standardUTCOffsetHours: -8},
  'new-york': {label: 'New York, NY', latitude: 40.7128, longitude: -74.006, timeZone: 'America/New_York',
    standardUTCOffsetHours: -5},
  'san-francisco': {label: 'San Francisco, CA', latitude: 37.7749, longitude: -122.4194, timeZone: PACIFIC,
    standardUTCOffsetHours: -8},
};

const builders = {
  tides: (resource, year) => buildTideYear(tideStations[resource], year),
  sky: async (resource, year) => computeSkyYear(skyPlaces[resource], year),
};
const resources = {tides: tideStations, sky: skyPlaces};
const cache = new Map();
const inFlight = new Map();

function cacheDirectory() {
  return path.join(process.env.STATE_DIR || 'data', 'environment');
}

/**
 * Whether a request names a known resource and a year served (last year to two years ahead).
 * @return {string|null} Why not, or null.
 */
export function environmentRequestProblem(kind, resource, year, now = new Date()) {
  if (!resources[kind]?.hasOwnProperty(resource)) return `Unknown ${kind} resource: ${resource}`;
  const currentYear = now.getUTCFullYear();
  if (!Number.isInteger(year) || year < currentYear - 1 || year > currentYear + 2) {
    return `Year out of range: ${year}`;
  }
  return null;
}

/**
 * A resource's year as gzipped JSON, built on first request (and kept).
 * @param {string} kind - 'tides' or 'sky'.
 * @param {string} resource - Resource name.
 * @param {number} year - Year.
 * @return {Promise<Buffer>} Gzipped JSON.
 */
export async function getEnvironmentYear(kind, resource, year) {
  const key = `${kind}-${resource}-${year}`;
  if (cache.has(key)) return cache.get(key);
  if (inFlight.has(key)) return inFlight.get(key);
  const file = path.join(cacheDirectory(), `${key}.json.gz`);
  const promise = (async () => {
    if (fs.existsSync(file)) return fs.readFileSync(file);
    const gzipped = zlib.gzipSync(JSON.stringify(await builders[kind](resource, year)));
    try {
      fs.mkdirSync(cacheDirectory(), {recursive: true});
      fs.writeFileSync(`${file}.tmp`, gzipped);
      fs.renameSync(`${file}.tmp`, file);
    } catch (error) {
      // Served from memory regardless.
    }
    return gzipped;
  })();
  inFlight.set(key, promise);
  try {
    const gzipped = await promise;
    cache.set(key, gzipped);
    return gzipped;
  } finally {
    inFlight.delete(key);
  }
}

/** Build this year's and next year's tides and sky ahead of requests, one at a time. */
export async function prewarmEnvironment(logger, now = new Date()) {
  const year = now.getUTCFullYear();
  for (const kind of ['sky', 'tides']) {
    for (const resource of Object.keys(resources[kind])) {
      for (const each of [year, year + 1]) {
        try {
          await getEnvironmentYear(kind, resource, each);
        } catch (error) {
          logger.error(`${kind} ${resource} ${each}: ${error.message}`);
        }
      }
    }
  }
}

/**
 * Express handler for /api/v1/:kind/:resource/:year.
 * @param {string} kind - 'tides' or 'sky'.
 * @param {object} logger - Logger.
 * @return {Function} Handler.
 */
export function environmentHandler(kind, logger) {
  return async (request, response) => {
    const resource = String(request.params.resource || '');
    const year = Number(request.params.year);
    const problem = environmentRequestProblem(kind, resource, year);
    if (problem) {
      response.status(problem.startsWith('Unknown') ? 404 : 400).type('text').send(problem);
      return;
    }
    try {
      const gzipped = await getEnvironmentYear(kind, resource, year);
      response.setHeader('Content-Type', 'application/json');
      // A year's data doesn't change once built.
      response.setHeader('Cache-Control', 'public, max-age=86400');
      response.setHeader('Vary', 'Accept-Encoding');
      if (/\bgzip\b/.test(request.headers['accept-encoding'] || '')) {
        response.setHeader('Content-Encoding', 'gzip');
        response.end(gzipped);
      } else {
        response.end(zlib.gunzipSync(gzipped));
      }
    } catch (error) {
      logger.error(`${kind} ${resource} ${year}: ${error.message}`);
      response.status(503).type('text').send(`No ${kind} available for ${resource} ${year} yet.`);
    }
  };
}
