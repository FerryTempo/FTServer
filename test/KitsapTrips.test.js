import fs from 'fs';
import {systemTerminals} from '../data/systems/SystemRoutes.js';
import {decodeTripUpdates} from '../src/systems/GtfsRealtime.js';
import {kitsapTripUpdates} from '../src/systems/KitsapFeed.js';
import {cancelledOnDay, gtfsInstant, localParts, sailingsOnDay} from '../src/systems/SystemTimetable.js';
import {buildSystemData, resetSystemState, systemTimetables, updatePositions, updateTripUpdates} from '../src/systems/SystemVessels.js';
import {getEpochSecondsFromWSDOT} from '../src/Utils.js';

const DAY = '2026-12-02';
const kitsap = (hhmm) => {
  const [hours, minutes] = hhmm.split(':').map(Number);
  return gtfsInstant(DAY, (hours * 3600) + (minutes * 60), 'America/Los_Angeles');
};
const clock = (epoch) => {
  const seconds = localParts(epoch, 'America/Los_Angeles').seconds;
  return `${String(Math.floor(seconds / 3600)).padStart(2, '0')}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}`;
};
const p50 = {lat: systemTerminals.P50.lat, lon: systemTerminals.P50.lon};
const record = (data, name) => data.vessels.find((vessel) => vessel.VesselName === name);
// Kingston's 10:45 from Pier 50 on 2 December 2026 (trip 800020 in both Kitsap's feeds and our timetable).
const KINGSTON_1045 = '800020';

describe('Kitsap trip updates', () => {
  beforeEach(resetSystemState);

  test('decode: trips, the vehicle on them, and predicted times at each stop (feed of 2 December, 09:47)', () => {
    const updates = decodeTripUpdates(fs.readFileSync('test/fixtures/kitsap-trips-2026-12-02.pb'));
    const trip = updates.find((update) => update.tripId === '621020');
    expect(trip).toMatchObject({routeId: '500', vehicleId: 'AdmPete', cancelled: false});
    expect(trip.stops.map((stop) => stop.stopId)).toEqual(['83', '82']);
    // A trip no boat is named for yet.
    expect(updates.find((update) => update.tripId === '196020').vehicleId).toBeNull();
    const {trips, cancelled} = kitsapTripUpdates(updates);
    // Ferry routes only, stops as our terminals, the first departure only while it hasn't left.
    expect(trips.map((entry) => entry.tripId).sort()).toEqual(['1662020', '196020', '1969020', '2069020', '621020', '800020']);
    expect(trips.find((entry) => entry.tripId === '621020')).toMatchObject({vehicleId: 'AdmPete',
      departure: expect.any(Number), arrivals: {BFF: expect.any(Number)}});
    // Under way: its first stop is gone, so no departure, only its arrival.
    expect(trips.find((entry) => entry.tripId === '1969020')).toMatchObject({vehicleId: 'AdmPete', departure: null,
      arrivals: {POR: expect.any(Number)}});
    expect(cancelled).toEqual([]);
  });

  test('the boat a trip names takes that sailing at the dock, not the one that docked first', () => {
    // Solano docked first, so it would take the 10:45; the feed names Lady Swift for it.
    updatePositions('kff', [{vehicleId: 'Solano', ...p50, time: kitsap('10:10'), speed: 0, heading: 0, source: 'feed'}]);
    buildSystemData(kitsap('10:10'));
    updatePositions('kff', [{vehicleId: 'Solano', ...p50, time: kitsap('10:30'), speed: 0, heading: 0, source: 'feed'},
      {vehicleId: 'LdySwft', ...p50, time: kitsap('10:30'), speed: 0, heading: 0, source: 'feed'}]);
    updatePositions('kff', [{vehicleId: 'Solano', ...p50, time: kitsap('09:00'), speed: 20, heading: 0, source: 'feed'}]);
    updateTripUpdates('kff', {trips: [{tripId: KINGSTON_1045, vehicleId: 'LdySwft', departure: kitsap('10:45'), arrivals: {}}],
      cancelled: []}, kitsap('10:30'));
    const data = buildSystemData(kitsap('10:30'));
    const lady = record(data, 'Lady Swift');
    expect(lady.OpRouteAbbrev).toEqual(['kff-ki']);
    expect(clock(getEpochSecondsFromWSDOT(lady.ScheduledDeparture))).toBe('10:45');
    expect(record(data, 'Solano')?.ScheduledDeparture && clock(getEpochSecondsFromWSDOT(record(data, 'Solano').ScheduledDeparture)))
        .not.toBe('10:45');
  });

  test('a boat underway carries the operator\'s predicted arrival as its ETA', () => {
    const kingston = {lat: systemTerminals.KFF.lat, lon: systemTerminals.KFF.lon};
    updatePositions('kff', [{vehicleId: 'LdySwft', ...p50, time: kitsap('10:40'), speed: 0, heading: 0, tripId: KINGSTON_1045,
      source: 'feed'}]);
    buildSystemData(kitsap('10:40'));
    const midway = {lat: (p50.lat + kingston.lat) / 2, lon: (p50.lon + kingston.lon) / 2};
    updatePositions('kff', [{vehicleId: 'LdySwft', ...midway, time: kitsap('10:55'), speed: 30, heading: 330,
      tripId: KINGSTON_1045, source: 'feed'}]);
    updateTripUpdates('kff', {trips: [{tripId: KINGSTON_1045, vehicleId: 'LdySwft', departure: null,
      arrivals: {KFF: kitsap('11:17')}}], cancelled: []}, kitsap('10:55'));
    const lady = record(buildSystemData(kitsap('10:55')), 'Lady Swift');
    expect(lady.AtDock).toBe(false);
    expect(clock(getEpochSecondsFromWSDOT(lady.Eta))).toBe('11:17');
    // Without current trip updates, no ETA from them.
    expect(record(buildSystemData(kitsap('11:00')), 'Lady Swift').Eta).toBeNull();
  });

  test('a trip the operator cancels is cancelled for the day, until the feed lists it running again', () => {
    const running = () => sailingsOnDay(systemTimetables.kff, 'kff-ki', DAY).some((sailing) => sailing.tripId === KINGSTON_1045);
    const off = () => cancelledOnDay(systemTimetables.kff, 'kff-ki', DAY).some((sailing) => sailing.tripId === KINGSTON_1045);
    expect(running()).toBe(true);
    updateTripUpdates('kff', {trips: [], cancelled: [KINGSTON_1045]}, kitsap('10:00'));
    expect(running()).toBe(false);
    expect(off()).toBe(true);
    // Dropped from the feed once past: still cancelled.
    updateTripUpdates('kff', {trips: [], cancelled: []}, kitsap('11:30'));
    expect(off()).toBe(true);
    // Listed running again: restored.
    updateTripUpdates('kff', {trips: [{tripId: KINGSTON_1045, vehicleId: null, departure: kitsap('10:45'), arrivals: {}}],
      cancelled: []}, kitsap('10:05'));
    expect(running()).toBe(true);
  });
});
