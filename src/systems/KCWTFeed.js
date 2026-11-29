/**
 * King County Water Taxi positions from WSDOT's VesselWatch (the Water Taxi layer, public but
 * undocumented): each boat's position, speed and heading, and the operator's "Water Taxi Alert" message.
 * Its route and dock fields lag (a boat sitting at Pier 50 can read as having left for Seacrest), so only
 * positions are used; SystemVessels works out docks and sailings.
 */
import fetch from 'node-fetch';
import {gtfsInstant} from './SystemTimetable.js';

export const KCWT_FEED_URL = 'https://wsdot.com/ferries/vesselwatch/VesselsKCM.ashx';
const TIME_ZONE = 'America/Los_Angeles';
const ROUTE_HINTS = {'WS-SEA': 'kcwt-ws', 'VI-SEA': 'kcwt-vi'};
// The feed's message when there's nothing to report.
const ROUTINE_MESSAGE = /^\s*all vessels (are )?(on time|on schedule)/i;

/** Epoch seconds of a feed time "MM/DD   HH:MM" (Pacific), in the year of the feed's timestamp. */
function feedTime(datetime, feedTimestamp) {
  const match = /^(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})/.exec(datetime || '');
  const yearMatch = /\/(\d{4})\s/.exec(feedTimestamp || '');
  if (!match || !yearMatch) return null;
  const [, month, day, hours, minutes] = match.map(Number);
  let year = Number(yearMatch[1]);
  // A December position in a January feed is last year's.
  const feedMonth = Number(/^(\d{1,2})\//.exec(feedTimestamp)?.[1]);
  if (feedMonth === 1 && month === 12) year -= 1;
  const date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return gtfsInstant(date, (hours * 3600) + (minutes * 60), TIME_ZONE);
}

/**
 * Parse the feed.
 * @param {object} feed - The VesselsKCM JSON.
 * @return {{positions: Array, message: object|null}} Water Taxi positions (for SystemVessels.updatePositions)
 *     and the operator's message (null when routine).
 */
export function parseKCWTFeed(feed) {
  const positions = (feed?.vessellist || [])
      .filter((vessel) => vessel.system === 'KCM')
      .map((vessel) => ({
        mmsi: vessel.mmsi,
        lat: Number(vessel.lat),
        lon: Number(vessel.lon),
        speed: Number(vessel.speed) || 0,
        heading: Number(vessel.head) || 0,
        time: feedTime(vessel.datetime, feed.timestamp),
        inService: vessel.inservice === 'True',
        routeHint: ROUTE_HINTS[vessel.route] || null,
        source: 'feed',
      }));
  const text = String(feed?.custmsgtxt || '').replace(/\s+/g, ' ').trim();
  return {
    positions,
    message: text && !ROUTINE_MESSAGE.test(text) ?
      {title: String(feed.custmsgtitle || 'Water Taxi Alert').trim(), text} :
      null,
  };
}

/** Fetch and parse the feed. */
export async function fetchKCWTFeed() {
  const response = await fetch(KCWT_FEED_URL, {signal: AbortSignal.timeout(15000)});
  if (!response.ok) {
    throw Error(response.statusText);
  }
  return parseKCWTFeed(JSON.parse(await response.text()));
}
