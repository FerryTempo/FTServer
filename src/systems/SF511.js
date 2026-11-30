/**
 * 511 SF Bay's open data API (511.org/open-data), for San Francisco Bay Ferry: its GTFS (datafeeds), vehicle
 * positions and service alerts. Needs SF511_API_KEY (a free token). Use is under 511's Data Disseminator
 * Agreement: the app credits "data provided by 511.org" with its data, and the key stays on the server. The
 * key travels in the URL, so it's kept out of logged errors (redactKeys). Default limit: 60 requests an hour.
 */
import {fetchAlerts, fetchVehiclePositions} from './GtfsRealtime.js';
import {systemFeeds} from './GtfsTimetableBuilder.js';

const API = 'https://api.511.org/transit';
const METRES_PER_SECOND_IN_KNOTS = 1.943844;

/**
 * A 511 API URL, or null without a key.
 * @param {string} endpoint - 'datafeeds', 'vehiclepositions' or 'servicealerts'.
 * @param {object} parameters - Query parameters besides the key.
 * @param {string|undefined} key - The token.
 * @return {string|null} The URL.
 */
export function sf511Url(endpoint, parameters, key = process.env.SF511_API_KEY) {
  if (!key) return null;
  return `${API}/${endpoint}?${new URLSearchParams({api_key: key, ...parameters})}`;
}

/** A message with any API key in a URL replaced. */
export function redactKeys(message) {
  return String(message).replace(/api_key=[^&\s]+/g, 'api_key=REDACTED');
}

/**
 * San Francisco Bay Ferry's vehicle positions as SystemVessels positions. 511 names each boat (vehicle ID
 * "Zalophus") and gives its route ('OA') and GTFS trip, whose legs SystemVessels picks between.
 * @param {Array<object>} vehicles - From decodeVehiclePositions.
 * @return {Array<object>} {vehicleId, lat, lon, speed, heading, time, routeHint, tripId, source}.
 */
export function sf511Positions(vehicles) {
  return vehicles
      .filter((vehicle) => Number.isFinite(vehicle.lat) && Number.isFinite(vehicle.lon) && vehicle.time)
      .map((vehicle) => ({
        vehicleId: vehicle.vehicleId || vehicle.label,
        lat: vehicle.lat,
        lon: vehicle.lon,
        speed: (vehicle.speedMps || 0) * METRES_PER_SECOND_IN_KNOTS,
        heading: vehicle.bearing || 0,
        time: vehicle.time,
        routeHint: systemFeeds.sfb.routes[vehicle.routeId] || null,
        tripId: vehicle.tripId || null,
        source: 'feed',
      }));
}

/** Fetch San Francisco Bay Ferry's positions (none without a key). */
export async function fetchSf511Positions() {
  const url = sf511Url('vehiclepositions', {agency: 'SB'});
  if (!url) return [];
  return sf511Positions(await fetchVehiclePositions(url).catch((error) => {
    throw new Error(redactKeys(error.message));
  }));
}

/** Fetch San Francisco Bay Ferry's service alerts (none without a key). */
export async function fetchSf511Alerts() {
  const url = sf511Url('servicealerts', {agency: 'SB'});
  if (!url) return [];
  return fetchAlerts(url).catch((error) => {
    throw new Error(redactKeys(error.message));
  });
}
