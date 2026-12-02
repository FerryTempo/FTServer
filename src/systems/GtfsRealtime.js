/**
 * GTFS-realtime feeds, decoded with a small protobuf reader for the few fields used: service alerts (King
 * County Metro's for the Water Taxi, Kitsap Transit's) and vehicle positions (Kitsap Transit's ferries).
 */
import fetch from 'node-fetch';

export const METRO_ALERTS_URL = 'https://s3.amazonaws.com/kcm-alerts-realtime-prod/alerts.pb';

/** A protobuf message's fields: field number -> values (numbers, or Buffers for length-delimited). */
function fields(buffer) {
  const result = new Map();
  let offset = 0;
  const varint = () => {
    let value = 0;
    let shift = 0;
    let byte;
    do {
      byte = buffer[offset++];
      value += (byte & 0x7f) * (2 ** shift);
      shift += 7;
    } while (byte & 0x80);
    return value;
  };
  while (offset < buffer.length) {
    const key = varint();
    const field = Math.floor(key / 8);
    const wireType = key % 8;
    let value;
    if (wireType === 0) {
      value = varint();
    } else if (wireType === 2) {
      const length = varint();
      value = buffer.subarray(offset, offset + length);
      offset += length;
    } else if (wireType === 1) {
      value = buffer.readBigUInt64LE(offset);
      offset += 8;
    } else if (wireType === 5) {
      value = buffer.readUInt32LE(offset);
      offset += 4;
    } else {
      throw new Error(`Unsupported protobuf wire type ${wireType}`);
    }
    if (!result.has(field)) result.set(field, []);
    result.get(field).push(value);
  }
  return result;
}

/** A TranslatedString's English text (else its first). */
function translated(buffer) {
  if (!buffer) return '';
  const translations = (fields(buffer).get(1) || []).map((translation) => {
    const parts = fields(translation);
    return {text: parts.get(1)?.[0]?.toString('utf8') || '', language: parts.get(2)?.[0]?.toString('utf8') || ''};
  });
  return (translations.find((entry) => /^en/i.test(entry.language)) || translations[0])?.text?.trim() || '';
}

/**
 * Alerts in a GTFS-realtime FeedMessage.
 * @param {Buffer} feed - The protobuf.
 * @return {Array<object>} {id, routeIds, periods: [{start, end}], title, text}.
 */
export function decodeAlerts(feed) {
  return (fields(feed).get(2) || []).flatMap((entityBuffer) => {
    const entity = fields(entityBuffer);
    const alertBuffer = entity.get(5)?.[0];
    if (!alertBuffer) return [];
    const alert = fields(alertBuffer);
    return [{
      id: entity.get(1)?.[0]?.toString('utf8') || '',
      routeIds: (alert.get(5) || []).map((selector) => fields(selector).get(2)?.[0]?.toString('utf8'))
          .filter(Boolean),
      periods: (alert.get(1) || []).map((range) => {
        const parts = fields(range);
        return {start: parts.get(1)?.[0] || 0, end: parts.get(2)?.[0] || 0};
      }),
      title: translated(alert.get(10)?.[0]),
      text: translated(alert.get(11)?.[0]),
    }];
  });
}

/**
 * The alerts active now for some routes, by our route ID.
 * @param {Array<object>} alerts - From decodeAlerts.
 * @param {object} routeMap - Feed route ID -> our route ID, or an array of them.
 * @param {number} now - Epoch seconds.
 * @return {object} Our route ID -> [{title, text}].
 */
export function activeAlertsByRoute(alerts, routeMap, now) {
  const byRoute = {};
  for (const alert of alerts) {
    const active = alert.periods.length === 0 ||
      alert.periods.some((period) => (!period.start || period.start <= now) && (!period.end || now <= period.end));
    if (!active || !(alert.title || alert.text)) continue;
    // A feed route can map to several of ours (San Francisco Bay Ferry's routes to their legs).
    for (const routeId of new Set(alert.routeIds.flatMap((id) => [].concat(routeMap[id] || [])))) {
      (byRoute[routeId] ??= []).push({title: alert.title || alert.text, text: alert.text || alert.title});
    }
  }
  return byRoute;
}

/** Fetch and decode a GTFS-realtime alerts feed. */
export async function fetchAlerts(url = METRO_ALERTS_URL) {
  const response = await fetch(url, {signal: AbortSignal.timeout(30000)});
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
  return decodeAlerts(Buffer.from(await response.arrayBuffer()));
}

/** A float32 field's value (the reader returns fixed32 fields as unsigned integers). */
function float32(value) {
  if (value === undefined) return undefined;
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32LE(value);
  return buffer.readFloatLE(0);
}

/**
 * Vehicle positions in a GTFS-realtime FeedMessage.
 * @param {Buffer} feed - The protobuf.
 * @return {Array<object>} {vehicleId, label, routeId, tripId, lat, lon, bearing, speedMps, time}.
 */
export function decodeVehiclePositions(feed) {
  return (fields(feed).get(2) || []).flatMap((entityBuffer) => {
    const vehicleBuffer = fields(entityBuffer).get(4)?.[0];
    if (!vehicleBuffer) return [];
    const vehicle = fields(vehicleBuffer);
    const trip = vehicle.get(1) ? fields(vehicle.get(1)[0]) : new Map();
    const position = vehicle.get(2) ? fields(vehicle.get(2)[0]) : null;
    const descriptor = vehicle.get(8) ? fields(vehicle.get(8)[0]) : new Map();
    if (!position) return [];
    return [{
      vehicleId: descriptor.get(1)?.[0]?.toString('utf8') || '',
      label: descriptor.get(2)?.[0]?.toString('utf8') || '',
      routeId: trip.get(5)?.[0]?.toString('utf8') || null,
      tripId: trip.get(1)?.[0]?.toString('utf8') || null,
      lat: float32(position.get(1)?.[0]),
      lon: float32(position.get(2)?.[0]),
      bearing: float32(position.get(3)?.[0]) ?? null,
      speedMps: float32(position.get(5)?.[0]) ?? null,
      time: vehicle.get(5)?.[0] || null,
    }];
  });
}

/** Fetch and decode a GTFS-realtime vehicle positions feed. */
/**
 * Trip updates in a GTFS-realtime FeedMessage (Kitsap Transit's): each trip's status, the vehicle on it, and
 * the predicted time at each stop still to come.
 * @param {Buffer} feed - The protobuf.
 * @return {Array<object>} {tripId, routeId, cancelled, vehicleId, stops: [{sequence, stopId, arrival, departure,
 *     skipped}]} (times in epoch seconds, or null).
 */
export function decodeTripUpdates(feed) {
  const eventTime = (buffer) => (buffer ? fields(buffer).get(2)?.[0] ?? null : null);
  return (fields(feed).get(2) || []).flatMap((entityBuffer) => {
    const update = fields(entityBuffer).get(3)?.[0];
    if (!update) return [];
    const parts = fields(update);
    const trip = parts.get(1) ? fields(parts.get(1)[0]) : new Map();
    const vehicle = parts.get(3) ? fields(parts.get(3)[0]) : new Map();
    return [{
      tripId: trip.get(1)?.[0]?.toString('utf8') || null,
      routeId: trip.get(5)?.[0]?.toString('utf8') || null,
      // TripDescriptor.schedule_relationship 3: CANCELED.
      cancelled: trip.get(4)?.[0] === 3,
      vehicleId: vehicle.get(1)?.[0]?.toString('utf8') || vehicle.get(2)?.[0]?.toString('utf8') || null,
      stops: (parts.get(2) || []).map((stopBuffer) => {
        const stop = fields(stopBuffer);
        return {
          sequence: stop.get(1)?.[0] ?? null,
          stopId: stop.get(4)?.[0]?.toString('utf8') || null,
          arrival: eventTime(stop.get(2)?.[0]),
          departure: eventTime(stop.get(3)?.[0]),
          // StopTimeUpdate.schedule_relationship 1: SKIPPED.
          skipped: stop.get(5)?.[0] === 1,
        };
      }),
    }];
  });
}

/** Fetch and decode a trip updates feed. */
export async function fetchTripUpdates(url) {
  const response = await fetch(url, {signal: AbortSignal.timeout(20000)});
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
  return decodeTripUpdates(Buffer.from(await response.arrayBuffer()));
}

export async function fetchVehiclePositions(url) {
  const response = await fetch(url, {signal: AbortSignal.timeout(20000)});
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
  return decodeVehiclePositions(Buffer.from(await response.arrayBuffer()));
}
