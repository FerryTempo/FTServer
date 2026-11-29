/**
 * Builds data/systems/<system>-timetable.json from each system's published GTFS, for the ferry systems
 * WSDOT doesn't serve (src/systems). Rerun when a feed changes (each file keeps its feed's dates; the
 * server logs once the timetable has run out):
 *
 *   node scripts/build-system-timetables.js <kcm-gtfs-dir> <sif-gtfs-dir>
 *
 * Feeds (unzipped):
 *   King County Metro (Water Taxi routes): https://metro.kingcounty.gov/GTFS/google_transit.zip
 *   NYC DOT Staten Island Ferry (NYC Open Data):
 *     https://data.cityofnewyork.us/api/views/b57i-ri22/files/7afb9c83-b214-4da7-8242-c178132e6d0f?download=true&filename=siferry-gtfs.zip
 *     (nyc.gov's own link refuses scripted downloads)
 */
import fs from 'fs';
import path from 'path';
import readline from 'readline';
import {fileURLToPath} from 'url';

const systems = {
  kcwt: {
    timeZone: 'America/Los_Angeles',
    source: 'https://metro.kingcounty.gov/GTFS/google_transit.zip',
    routes: {'100336': 'kcwt-ws', '100337': 'kcwt-vi'},
    stops: {'1907': 'P50', '1889': 'P50', '99997': 'SCR', '99908': 'VSH'},
  },
  sif: {
    timeZone: 'America/New_York',
    source: 'https://data.cityofnewyork.us/d/b57i-ri22 (NYC DOT siferry-gtfs.zip)',
    routes: {'SIF': 'sif'},
    stops: {'stgeorge': 'STG', 'whitehall': 'WHT'},
  },
};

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

/** Each row of a GTFS file as an object, streamed (stop_times.txt can be hundreds of MB). */
async function forEachRow(file, callback) {
  if (!fs.existsSync(file)) return;
  const lines = readline.createInterface({input: fs.createReadStream(file), crlfDelay: Infinity});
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

function seconds(time) {
  const [hours, minutes, secs] = time.split(':').map(Number);
  return (hours * 3600) + (minutes * 60) + (secs || 0);
}

function isoDate(gtfsDate) {
  return `${gtfsDate.slice(0, 4)}-${gtfsDate.slice(4, 6)}-${gtfsDate.slice(6, 8)}`;
}

async function build(systemId, gtfsDir) {
  const config = systems[systemId];
  const trips = new Map();
  await forEachRow(path.join(gtfsDir, 'trips.txt'), (row) => {
    const route = config.routes[row.route_id];
    if (route) {
      trips.set(row.trip_id, {route, service: row.service_id, block: row.block_id || null, stops: []});
    }
  });
  await forEachRow(path.join(gtfsDir, 'stop_times.txt'), (row) => {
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
  await forEachRow(path.join(gtfsDir, 'calendar.txt'), (row) => {
    if (!serviceIds.has(row.service_id)) return;
    const service = serviceFor(row.service_id);
    service.days = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
        .map((day) => Number(row[day]));
    service.start = isoDate(row.start_date);
    service.end = isoDate(row.end_date);
  });
  await forEachRow(path.join(gtfsDir, 'calendar_dates.txt'), (row) => {
    if (!serviceIds.has(row.service_id)) return;
    serviceFor(row.service_id)[row.exception_type === '1' ? 'add' : 'remove'].push(isoDate(row.date));
  });

  // A service that never runs (no weekdays, no added dates) is dropped with its trips.
  for (const [id, service] of Object.entries(services)) {
    if (!service.days.some(Boolean) && service.add.length === 0) {
      console.warn(`${systemId}: service ${id} never runs; skipped`);
      delete services[id];
    }
  }
  const rows = [];
  for (const trip of trips.values()) {
    if (!services[trip.service]) continue;
    const stops = trip.stops.sort((first, second) => first.sequence - second.sequence);
    const from = stops[0];
    const to = stops[stops.length - 1];
    if (!from?.terminal || !to?.terminal || from.terminal === to.terminal) {
      throw new Error(`${systemId}: trip with unmapped stops ${stops.map((stop) => stop.stopId).join(' > ')}`);
    }
    rows.push([trip.route, trip.service, trip.block, from.terminal, from.departure, to.terminal, to.arrival]);
  }
  rows.sort((first, second) => first[0].localeCompare(second[0]) || first[4] - second[4] ||
    first[3].localeCompare(second[3]) || first[1].localeCompare(second[1]));

  let feedVersion = null;
  let validFrom = null;
  let validThru = null;
  await forEachRow(path.join(gtfsDir, 'feed_info.txt'), (row) => {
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
    // [route, service, block, from terminal, departure seconds, to terminal, arrival seconds]; seconds from
    // the service day's noon minus 12 hours (GTFS time: may pass 24:00 for after-midnight sailings).
    trips: rows,
  };
}

async function main() {
  const [kcmDir, sifDir] = process.argv.slice(2);
  if (!kcmDir || !sifDir) {
    console.error('Usage: node scripts/build-system-timetables.js <kcm-gtfs-dir> <sif-gtfs-dir>');
    process.exit(1);
  }
  const outputDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'systems');
  fs.mkdirSync(outputDir, {recursive: true});
  for (const [systemId, dir] of [['kcwt', kcmDir], ['sif', sifDir]]) {
    const timetable = await build(systemId, dir);
    const file = path.join(outputDir, `${systemId}-timetable.json`);
    fs.writeFileSync(file, `${JSON.stringify(timetable)}\n`);
    console.log(`${file}: ${timetable.trips.length} trips, ${Object.keys(timetable.services).length} services, ` +
      `${timetable.validFrom} to ${timetable.validThru}`);
  }
}

main();
