/**
 * Kitsap Transit's ferries from its GTFS-realtime vehicle positions (buses too; only the ferries are kept,
 * by SystemVessels.updatePositions): each boat's position, speed and heading every few seconds and, in
 * service, the route and GTFS trip it's on. Data: Kitsap Transit (Developer User Agreement).
 */
import {fetchTripUpdates, fetchVehiclePositions} from './GtfsRealtime.js';
import {systemFeeds} from './GtfsTimetableBuilder.js';

export const KITSAP_VEHICLES_URL = 'https://kttracker.com/gtfsrt/vehicles';
export const KITSAP_ALERTS_URL = 'https://kttracker.com/gtfsrt/alerts';
export const KITSAP_TRIPS_URL = 'https://kttracker.com/gtfsrt/trips';
const METRES_PER_SECOND_IN_KNOTS = 1.943844;

/**
 * Kitsap vehicle positions as SystemVessels positions.
 * @param {Array<object>} vehicles - From decodeVehiclePositions.
 * @return {Array<object>} {vehicleId, lat, lon, speed, heading, time, routeHint, tripId, source, reportsTrips}.
 *     Kitsap gives a running boat its trip, at the dock too: one without a trip is tied up.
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
        reportsTrips: true,
      }));
}

/**
 * Kitsap's ferry trip updates, for SystemVessels.updateTripUpdates: each trip the feed names, with the vehicle
 * on it, its first departure and its predicted arrivals at our terminals, and the trips it has cancelled.
 * @param {Array<object>} updates - From decodeTripUpdates.
 * @return {{trips: Array<object>, cancelled: Array<string>}} trips: {tripId, vehicleId, departure, arrivals:
 *     {terminal: time}}.
 */
export function kitsapTripUpdates(updates) {
  const {routes, stops} = systemFeeds.kff;
  const ferries = updates.filter((update) => update.tripId && routes[update.routeId]);
  return {
    trips: ferries.filter((update) => !update.cancelled).map((update) => {
      const ordered = [...update.stops].sort((first, second) => (first.sequence ?? 0) - (second.sequence ?? 0));
      const first = ordered.find((stop) => stop.departure && stop.sequence === 1);
      return {
        tripId: update.tripId,
        vehicleId: update.vehicleId,
        // Only when the trip hasn't left its first stop (once it has, the feed drops that stop).
        departure: first?.departure ?? null,
        arrivals: Object.fromEntries(ordered.filter((stop) => stop.arrival && !stop.skipped && stops[stop.stopId])
            .map((stop) => [stops[stop.stopId], stop.arrival])),
      };
    }),
    cancelled: ferries.filter((update) => update.cancelled).map((update) => update.tripId),
  };
}

/** Fetch Kitsap's ferry trip updates. */
export async function fetchKitsapTripUpdates() {
  return kitsapTripUpdates(await fetchTripUpdates(KITSAP_TRIPS_URL));
}

/** Fetch Kitsap's vehicle positions. */
export async function fetchKitsapPositions() {
  return kitsapPositions(await fetchVehiclePositions(KITSAP_VEHICLES_URL));
}
