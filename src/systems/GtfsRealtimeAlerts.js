/**
 * Service alerts from a GTFS-realtime feed (King County Metro's covers the Water Taxi routes), decoded
 * with a small protobuf reader for the few fields used: each alert's routes, active periods and English
 * header and description.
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
 * @param {object} routeMap - Feed route ID -> our route ID.
 * @param {number} now - Epoch seconds.
 * @return {object} Our route ID -> [{title, text}].
 */
export function activeAlertsByRoute(alerts, routeMap, now) {
  const byRoute = {};
  for (const alert of alerts) {
    const active = alert.periods.length === 0 ||
      alert.periods.some((period) => (!period.start || period.start <= now) && (!period.end || now <= period.end));
    if (!active || !(alert.title || alert.text)) continue;
    for (const routeId of new Set(alert.routeIds.map((id) => routeMap[id]).filter(Boolean))) {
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
