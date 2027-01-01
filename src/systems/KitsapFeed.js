/**
 * Kitsap Transit's ferries from its GTFS-realtime vehicle positions (buses too; only the ferries are kept,
 * by SystemVessels.updatePositions): each boat's position, speed and heading every few seconds and, in
 * service, the route and GTFS trip it's on. Data: Kitsap Transit (Developer User Agreement).
 */
import fetch from 'node-fetch';
import {serviceChanges} from '../../data/systems/ServiceChanges.js';
import {activeAlertsByRoute, fetchTripUpdates, fetchVehiclePositions} from './GtfsRealtime.js';
import {systemFeeds} from './GtfsTimetableBuilder.js';

export const KITSAP_VEHICLES_URL = 'https://kttracker.com/gtfsrt/vehicles';
// The data behind Kitsap's Rider Alerts page (kitsaptransit.com/alerts). Its GTFS-realtime alerts feed
// (kttracker.com/gtfsrt/alerts) stays empty, even with ferries cancelled (January 1, 2027). Undocumented, so it
// may change: kitsapAlertState says when it was last read.
export const KITSAP_ALERTS_URL = 'https://api.prod.simplifytransit.com/public/alerts/kitsap-transit';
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
        routeHint: systemFeeds.kf.routes[vehicle.routeId] || null,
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
  const {routes, stops} = systemFeeds.kf;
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

/** The latest rider alerts about ferries, and when they were last read (epoch seconds, or null). */
export const kitsapAlertState = {alerts: [], readAt: null};

/** The English text of a rider alert's field, else its first. */
function english(translations) {
  const texts = translations || [];
  return (texts.find((entry) => /^en/i.test(entry.language)) || texts[0])?.text?.trim() || '';
}

/**
 * Kitsap's rider alerts about its ferries, in decodeAlerts' shape (the feed also has its buses').
 * @param {Array<object>} riderAlerts - The feed's JSON.
 * @return {Array<object>} {id, routeIds, agencyWide, periods: [{start, end}], title, text}. An alert for the
 *     whole agency is every ferry route's if it mentions ferries.
 */
export function kitsapRiderAlerts(riderAlerts) {
  if (!Array.isArray(riderAlerts)) throw new Error('not a list of alerts');
  const ferryRoutes = Object.keys(systemFeeds.kf.routes);
  return riderAlerts.flatMap((alert) => {
    const title = english(alert.header_text);
    const text = english(alert.description_text);
    const entities = alert.informed_entity || [];
    const agencyWide = entities.some((entity) => entity.agency_id && !entity.route_id && !entity.stop_id) &&
      /\bferr(y|ies)\b/i.test(`${title} ${text}`);
    const routeIds = agencyWide ? ferryRoutes :
      entities.map((entity) => String(entity.route_id)).filter((routeId) => ferryRoutes.includes(routeId));
    if (!routeIds.length) return [];
    return [{
      id: alert.uuid,
      routeIds,
      agencyWide,
      periods: (alert.active_period || []).map(({start, end}) => ({start: start || 0, end: end || 0})),
      title,
      text,
    }];
  });
}

/** The alerts no service change already covers (`kitsapAlerts` in data/systems/ServiceChanges.js). */
export function uncoveredAlerts(alerts, changes = serviceChanges) {
  const covered = new Set(changes.flatMap((change) => change.kitsapAlerts || []));
  return alerts.filter((alert) => !covered.has(alert.id));
}

/** Read Kitsap's rider alerts into kitsapAlertState. */
export async function readKitsapAlerts(now) {
  const response = await fetch(KITSAP_ALERTS_URL, {signal: AbortSignal.timeout(20000)});
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
  Object.assign(kitsapAlertState, {alerts: kitsapRiderAlerts(await response.json()), readAt: now});
}

/** The rider alerts to show now, by our route ID: from the last read, so one still ends on time if reads fail. */
export function kitsapAlertsByRoute(now) {
  return activeAlertsByRoute(uncoveredAlerts(kitsapAlertState.alerts), systemFeeds.kf.routes, now);
}
