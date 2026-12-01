/**
 * Builds a system timetable (the shape of data/systems/<system>-timetable.json, read by SystemTimetable.js)
 * from the system's published GTFS: only its ferry routes' trips, each as one sailing between terminals.
 * Used by scripts/build-system-timetables.js (an unzipped feed) and TimetableRefresh.js (the zip, daily).
 */
import fs from 'fs';
import path from 'path';
import readline from 'readline';
import {Readable} from 'stream';
import zlib from 'zlib';
import {systemRoutes} from '../../data/systems/SystemRoutes.js';
import {sf511Url} from './SF511.js';

export const systemFeeds = {
  kcwt: {
    timeZone: 'America/Los_Angeles',
    url: 'https://metro.kingcounty.gov/GTFS/google_transit.zip',
    source: 'https://metro.kingcounty.gov/GTFS/google_transit.zip',
    routes: {'100336': 'kcwt-ws', '100337': 'kcwt-vi'},
    stops: {'1907': 'P50', '1889': 'P50', '99997': 'SCR', '99908': 'VSH'},
  },
  kff: {
    timeZone: 'America/Los_Angeles',
    // Kitsap Transit's feed, as Sound Transit's OneBusAway mirrors it (Kitsap posts it on Transitland, whose
    // downloads need an account). Fast ferries 400-405 (one route per direction); foot ferries 500, 501.
    url: 'https://gtfs.sound.obaweb.org/prod/20_gtfs.zip',
    source: 'https://gtfs.sound.obaweb.org/prod/20_gtfs.zip (Kitsap Transit GTFS)',
    routes: {
      '400': 'kff-br', '403': 'kff-br', '401': 'kff-ki', '404': 'kff-ki', '402': 'kff-so', '405': 'kff-so',
      '500': 'kff-po', '501': 'kff-an',
    },
    // The foot ferries' Bremerton dock (82) is beside the fast ferry dock (230): one terminal here.
    stops: {'230': 'BFF', '82': 'BFF', '246': 'KFF', '969': 'SFF', '261': 'P50', '83': 'POR', '84': 'ANN'},
  },
  sfb: {
    timeZone: 'America/Los_Angeles',
    // 511.org's copy of San Francisco Bay Ferry's feed (needs SF511_API_KEY; data provided by 511.org).
    url: () => sf511Url('datafeeds', {operator_id: 'SB'}),
    source: '511.org datafeeds, operator SB (San Francisco Bay Ferry)',
    // Trips calling at three terminals (Alameda > Oakland > San Francisco) become one sailing per leg, each on
    // the route between its two terminals. The feed's routes, for its trips, alerts and vehicles.
    routes: {
      'OA': ['sfb-oak', 'sfb-ala', 'sfb-oa'], 'SSF': ['sfb-so', 'sfb-sa', 'sfb-oa'], 'VJO': ['sfb-vj', 'sfb-mi'],
      'HB': ['sfb-hb'], 'RCH': ['sfb-ri'], 'SEA': ['sfb-se'], 'OAS': ['sfb-sh'],
    },
    // The Ferry Building's gates are one terminal.
    stops: {
      '7201': 'FBG', '72011': 'FBG', '72012': 'FBG', '72013': 'FBG', 'gatee': 'FBG', 'gateef': 'FBG', 'gatef': 'FBG',
      'gateg': 'FBG', '7209': 'OAK', '7208': 'ALA', '7205': 'SSF', '7206': 'HBF', '7211': 'RCH', '7207': 'SPL',
      '7212': 'VJO', '7213': 'MAR', '7216': 'ALS', '7215': 'JLS',
    },
  },
  ggf: {
    timeZone: 'America/Los_Angeles',
    // 511.org's copy of Golden Gate Ferry's feed (Golden Gate publishes no data licence; 511's agreement covers
    // its copy). Its "Triangle Ferry" trips run passengers to Tiburon, then empty to Angel Island: legs between
    // two Marin docks have no route and are skipped.
    url: () => sf511Url('datafeeds', {operator_id: 'GF'}),
    source: '511.org datafeeds, operator GF (Golden Gate Ferry)',
    routes: {'LSSF': ['ggf-la'], 'SSSF': ['ggf-sa'], 'TBSF': ['ggf-ti'], 'AISF': ['ggf-an'],
      'TRIA': ['ggf-ti', 'ggf-an', 'ggf-sa', 'ggf-la']},
    stops: {'43008': 'GGB', '43000': 'GGB', '43004': 'LRK', '43003': 'SAU', '43007': 'TIB', '43002': 'ANG'},
  },
  sif: {
    timeZone: 'America/New_York',
    // NYC Open Data's copy of NYC DOT's feed: nyc.gov's own link refuses scripted downloads.
    url: 'https://data.cityofnewyork.us/api/views/b57i-ri22/files/7afb9c83-b214-4da7-8242-c178132e6d0f?download=true&filename=siferry-gtfs.zip',
    source: 'https://data.cityofnewyork.us/d/b57i-ri22 (NYC DOT siferry-gtfs.zip)',
    routes: {'SIF': 'sif'},
    stops: {'stgeorge': 'STG', 'whitehall': 'WHT'},
    // Its feed has no blocks: chain each arrival to the next departure from that dock after a 5-minute
    // turnaround (the timetable's own: nearly every arrival has a departure 5 minutes later).
    chainBlocks: {turnaroundSeconds: 300},
  },
};

/** The system's route between two terminals. */
function legRoute(systemId, from, to) {
  return Object.keys(systemRoutes).find((routeId) => systemRoutes[routeId].system === systemId &&
    systemRoutes[routeId].terminals.includes(from) && systemRoutes[routeId].terminals.includes(to)) || null;
}

function parseCsvLine(line) {
  const fields = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < line.length; index++) {
    const character = line[index];
    if (quoted) {
      if (character === '"' && line[index + 1] === '"') {
        field += '"';
        index++;
      } else if (character === '"') {
        quoted = false;
      } else {
        field += character;
      }
    } else if (character === '"') {
      quoted = true;
    } else if (character === ',') {
      fields.push(field);
      field = '';
    } else {
      field += character;
    }
  }
  fields.push(field);
  return fields;
}

/** Each CSV row of a stream as an object, streamed (stop_times.txt can be hundreds of MB). */
async function forEachCsvRow(input, callback) {
  const lines = readline.createInterface({input, crlfDelay: Infinity});
  let header = null;
  for await (const rawLine of lines) {
    const line = rawLine.replace(/^﻿/, '');
    if (!line.trim()) continue;
    const fields = parseCsvLine(line);
    if (!header) {
      header = fields.map((name) => name.trim());
      continue;
    }
    callback(Object.fromEntries(header.map((name, index) => [name, fields[index] ?? ''])));
  }
}

/** A GTFS reader over an unzipped feed directory. */
export function directoryReader(dir) {
  return async (fileName, callback) => {
    const file = path.join(dir, fileName);
    if (fs.existsSync(file)) await forEachCsvRow(fs.createReadStream(file), callback);
  };
}

/**
 * A GTFS reader over a zip in memory: entries are found from the zip's central directory and inflated
 * as they're read (stored or deflated entries, as GTFS feeds are).
 * @param {Buffer} zip - The feed's zip file.
 * @return {Function} (fileName, callback) reader.
 */
export function zipReader(zip) {
  const endOffset = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (endOffset < 0) throw new Error('Not a zip file (no end of central directory).');
  const entryCount = zip.readUInt16LE(endOffset + 10);
  let offset = zip.readUInt32LE(endOffset + 16);
  const entries = new Map();
  for (let index = 0; index < entryCount; index++) {
    if (zip.readUInt32LE(offset) !== 0x02014b50) throw new Error('Bad zip central directory.');
    const method = zip.readUInt16LE(offset + 10);
    const compressedSize = zip.readUInt32LE(offset + 20);
    const nameLength = zip.readUInt16LE(offset + 28);
    const extraLength = zip.readUInt16LE(offset + 30);
    const commentLength = zip.readUInt16LE(offset + 32);
    const localOffset = zip.readUInt32LE(offset + 42);
    const name = zip.toString('utf8', offset + 46, offset + 46 + nameLength);
    entries.set(path.basename(name), {method, compressedSize, localOffset});
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return async (fileName, callback) => {
    const entry = entries.get(fileName);
    if (!entry) return;
    const local = entry.localOffset;
    const dataStart = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(dataStart, dataStart + entry.compressedSize);
    if (entry.method !== 0 && entry.method !== 8) throw new Error(`Unsupported zip method ${entry.method}.`);
    const stream = Readable.from([data]);
    await forEachCsvRow(entry.method === 8 ? stream.pipe(zlib.createInflateRaw()) : stream, callback);
  };
}

function seconds(time) {
  const [hours, minutes, secs] = time.split(':').map(Number);
  return (hours * 3600) + (minutes * 60) + (secs || 0);
}

function isoDate(gtfsDate) {
  return `${gtfsDate.slice(0, 4)}-${gtfsDate.slice(4, 6)}-${gtfsDate.slice(6, 8)}`;
}

/**
 * Blocks (a boat's run for the day) for a feed without them, per service: each departure goes to the boat
 * that has waited longest at its dock, ready a turnaround after arriving (first in, first out, as boats
 * queue at the slips); with none ready, a boat enters service and starts a new block.
 * @param {Array<Array>} rows - Timetable rows (block, index 2, is set where null).
 * @param {number} turnaroundSeconds - Shortest turnaround.
 */
export function chainBlocks(rows, turnaroundSeconds) {
  const byService = new Map();
  for (const row of rows) {
    if (!row[2]) (byService.get(row[1]) ?? byService.set(row[1], []).get(row[1])).push(row);
  }
  for (const [service, trips] of byService) {
    trips.sort((first, second) => first[4] - second[4]);
    // Boats at each dock: {block, readyAt}, in arrival order.
    const waiting = new Map();
    let count = 0;
    for (const trip of trips) {
      const [, , , from, departure, to, arrival] = trip;
      const queue = waiting.get(from) ?? [];
      const index = queue.findIndex((boat) => boat.readyAt <= departure);
      const boat = index >= 0 ? queue.splice(index, 1)[0] : {block: `${service}-${++count}`};
      waiting.set(from, queue);
      trip[2] = boat.block;
      const arriving = waiting.get(to) ?? [];
      arriving.push({block: boat.block, readyAt: arrival + turnaroundSeconds});
      arriving.sort((first, second) => first.readyAt - second.readyAt);
      waiting.set(to, arriving);
    }
  }
}

/**
 * Build a system's timetable from its feed.
 * @param {string} systemId - A systemFeeds key.
 * @param {Function} readRows - (fileName, callback) reader (directoryReader or zipReader).
 * @param {Function} warn - For skipped services.
 * @return {Promise<object>} The timetable.
 */
export async function buildTimetable(systemId, readRows, warn = () => {}) {
  const config = systemFeeds[systemId];
  const trips = new Map();
  await readRows('trips.txt', (row) => {
    const route = config.routes[row.route_id];
    if (route) {
      // Each sailing's route comes from its terminals.
      trips.set(row.trip_id, {id: row.trip_id, route, service: row.service_id, block: row.block_id || null, stops: []});
    }
  });
  await readRows('stop_times.txt', (row) => {
    const trip = trips.get(row.trip_id);
    if (trip) {
      trip.stops.push({
        sequence: Number(row.stop_sequence),
        terminal: config.stops[row.stop_id],
        stopId: row.stop_id,
        arrival: seconds(row.arrival_time),
        departure: seconds(row.departure_time),
      });
    }
  });

  const serviceIds = new Set([...trips.values()].map((trip) => trip.service));
  const services = {};
  const serviceFor = (id) => services[id] ??= {days: [0, 0, 0, 0, 0, 0, 0], start: null, end: null, add: [], remove: []};
  await readRows('calendar.txt', (row) => {
    if (!serviceIds.has(row.service_id)) return;
    const service = serviceFor(row.service_id);
    service.days = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
        .map((day) => Number(row[day]));
    service.start = isoDate(row.start_date);
    service.end = isoDate(row.end_date);
  });
  await readRows('calendar_dates.txt', (row) => {
    if (!serviceIds.has(row.service_id)) return;
    serviceFor(row.service_id)[row.exception_type === '1' ? 'add' : 'remove'].push(isoDate(row.date));
  });

  // A service that never runs (no weekdays, no added dates) is dropped with its trips.
  for (const [id, service] of Object.entries(services)) {
    if (!service.days.some(Boolean) && service.add.length === 0) {
      warn(`${systemId}: service ${id} never runs; skipped`);
      delete services[id];
    }
  }
  const rows = [];
  for (const trip of trips.values()) {
    if (!services[trip.service]) continue;
    const stops = trip.stops.sort((first, second) => first.sequence - second.sequence);
    if (stops.length < 2 || stops.some((stop) => !stop.terminal)) {
      throw new Error(`${systemId}: trip with unmapped stops ${stops.map((stop) => stop.stopId).join(' > ')}`);
    }
    // A trip calling at three terminals is a sailing per leg, each on the route between its two.
    for (const [from, to] of stops.slice(1).map((stop, index) => [stops[index], stop])) {
      if (from.terminal === to.terminal) continue;
      const route = legRoute(systemId, from.terminal, to.terminal);
      // A leg no route serves is an empty move (Golden Gate's Tiburon to Angel Island; Kitsap's last
      // Annapolis boat going on to Port Orchard).
      if (!route) {
        warn(`${systemId}: no route for ${from.terminal} > ${to.terminal} (trip ${trip.id}); skipped`);
        continue;
      }
      rows.push([route, trip.service, trip.block, from.terminal, from.departure, to.terminal, to.arrival, trip.id]);
    }
  }
  rows.sort((first, second) => first[0].localeCompare(second[0]) || first[4] - second[4] ||
    first[3].localeCompare(second[3]) || first[1].localeCompare(second[1]));
  if (config.chainBlocks) chainBlocks(rows, config.chainBlocks.turnaroundSeconds);

  // The prices the feed gives each of its routes, to check the fares listed (SystemFares.js).
  const prices = {};
  const fares = {};
  await readRows('fare_attributes.txt', (row) => {
    prices[row.fare_id] = Number(row.price);
  });
  await readRows('fare_rules.txt', (row) => {
    if (config.routes[row.route_id] && Number.isFinite(prices[row.fare_id])) {
      fares[row.route_id] = [...new Set([...(fares[row.route_id] || []), prices[row.fare_id]])].sort((a, b) => a - b);
    }
  });

  let feedVersion = null;
  let validFrom = null;
  let validThru = null;
  await readRows('feed_info.txt', (row) => {
    feedVersion = row.feed_version || null;
    validFrom = row.feed_start_date ? isoDate(row.feed_start_date) : null;
    validThru = row.feed_end_date ? isoDate(row.feed_end_date) : null;
  });
  const serviceDates = Object.values(services).flatMap((service) => [service.start, service.end, ...service.add])
      .filter(Boolean).sort();
  return {
    system: systemId,
    timeZone: config.timeZone,
    source: config.source,
    feedVersion,
    validFrom: validFrom || serviceDates[0],
    validThru: validThru || serviceDates[serviceDates.length - 1],
    services,
    fares,
    // [route, service, block, from terminal, departure seconds, to terminal, arrival seconds, trip ID]; GTFS times
    // (from the service day's noon minus 12 hours; may pass 24:00 for after-midnight sailings).
    trips: rows,
  };
}
