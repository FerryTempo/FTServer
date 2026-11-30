/**
 * Kitsap Transit's ferries from its GTFS-realtime vehicle positions (buses too; only the ferries are kept,
 * by SystemVessels.updatePositions): each boat's position, speed and heading every few seconds and, in
 * service, the route and GTFS trip it's on. Data: Kitsap Transit (Developer User Agreement).
 */
import {fetchVehiclePositions} from './GtfsRealtime.js';
import {systemFeeds} from './GtfsTimetableBuilder.js';

export const KITSAP_VEHICLES_URL = 'https://kttracker.com/gtfsrt/vehicles';
export const KITSAP_ALERTS_URL = 'https://kttracker.com/gtfsrt/alerts';
const METRES_PER_SECOND_IN_KNOTS = 1.943844;

/**
 * Kitsap vehicle positions as SystemVessels positions.
 * @param {Array<object>} vehicles - From decodeVehiclePositions.
 * @return {Array<object>} {vehicleId, lat, lon, speed, heading, time, routeHint, tripId, source}.
 */
export function kitsapPositions(vehicles) {
  return vehicles
      .filter((vehicle) => Number.isFinite(vehicle.lat) && Number.isFinite(vehicle.lon) && vehicle.time)
      .map((vehicle) => ({
        vehicleId: vehicle.vehicleId || vehicle.label,
        lat: vehicle.lat,
        lon: vehicle.lon,
        speed: (vehicle.speedMps || 0) * METRES_PER_SECOND_IN_KNOTS,
        heading: vehicle.bearing || 0,
        time: vehicle.time,
        routeHint: systemFeeds.kff.routes[vehicle.routeId] || null,
        tripId: vehicle.tripId || null,
        source: 'feed',
      }));
}

/** Fetch Kitsap's vehicle positions. */
export async function fetchKitsapPositions() {
  return kitsapPositions(await fetchVehiclePositions(KITSAP_VEHICLES_URL));
}
