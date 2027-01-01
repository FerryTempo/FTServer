import fs from 'fs';
import os from 'os';
import path from 'path';
import routePositionData from '../data/RoutePositionData.js';
import WrongWayLog from '../src/WrongWayLog.js';

// Our data for Seattle / Bainbridge, polled 31 December 2026 from 5:48 PM until the Tacoma docked in
// Seattle, still listed for Bainbridge; the Wenatchee really was crossing to Bainbridge.
const recorded = JSON.parse(fs.readFileSync(
    new URL('./fixtures/wrong-way-sea-bi-2026-12-31.json', import.meta.url), 'utf8'));
const polls = recorded.polls.map(([time, ...boats]) => ({
  time,
  data: {'sea-bi': {boatData: Object.fromEntries(boats.map((values, index) => [
    `boat${index + 1}`, Object.fromEntries(recorded.fields.map((field, column) => [field, values[column]])),
  ]))}},
}));

const T = 1798768000;
const line = routePositionData['sea-bi']; // Bainbridge to Seattle.
const pointAt = (fraction) => {
  const [start, end] = [line[0], line.at(-1)];
  return start.map((value, axis) => value + (end[axis] - value) * fraction);
};
// A boat listed from Seattle to Bainbridge, `progress` of the way there.
const boat = (seconds, progress, more = {}) => {
  const [Latitude, Longitude] = pointAt(1 - progress);
  return {'sea-bi': {boatData: {boat1: {
    VesselName: 'Tacoma', OnDuty: true, AtDock: false, Latitude, Longitude, Direction: 'WN',
    DepartingTerminalAbbrev: 'P52', ArrivingTerminalAbbrev: 'BBI', ScheduledDeparture: T, LeftDock: T,
    EstimatedETA: T + 2000, Speed: 17, Heading: 275, PositionUpdated: T + seconds, ...more,
  }}}};
};
const play = (log, steps) => steps.forEach(([seconds, progress, more]) =>
  log.record(boat(seconds, progress, more), T + seconds + 5));
const back = {Heading: 99};
const out = [[0, 0.1], [600, 0.5], [1200, 0.99]];
const returning = [[1300, 0.97, back], [1320, 0.95, back], [1340, 0.92, back], [1360, 0.9, back]];

describe('WrongWayLog', () => {
  test('the recorded evening: catches the Tacoma, not the Wenatchee', () => {
    const log = new WrongWayLog({directory: ''});
    polls.forEach(({time, data}) => log.record(data, time));
    const {crossings, entries} = log.list();
    expect(crossings).toBe(1); // The Wenatchee was still crossing.
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      result: 'right', vessel: 'Tacoma', from: 'P52', to: 'BBI', docked: 'P52', triangle: false,
    });
    expect(entries[0].caughtAt - polls[0].time).toBeLessThan(120);
  });

  test('a missed stop is caught soon after the boat leaves, once', () => {
    const log = new WrongWayLog({directory: ''});
    play(log, [...out, ...returning, [1400, 0.85, back], [2400, 0.01, {...back, AtDock: true}]]);
    expect(log.list().entries).toHaveLength(1);
    expect(log.list().entries[0]).toMatchObject({result: 'right', reachedPort: true, caughtAt: T + 1345});
  });

  test('a boat that turns back mid-crossing is told apart, and one that resumes is a false alarm', () => {
    const log = new WrongWayLog({directory: ''});
    play(log, [[0, 0.1], [600, 0.5], [620, 0.48, back], [640, 0.46, back], [680, 0.42, back],
      [900, 0.6], [1500, 1, {AtDock: true}]]);
    expect(log.list().entries[0]).toMatchObject({result: 'falseAlarm', reachedPort: false});
  });

  test('a normal crossing, drifting, docking maneuvers and repeated positions are not caught', () => {
    for (const steps of [
      [],
      [[1300, 0.97, {Speed: 2}], [1320, 0.95, {Speed: 2}], [1400, 0.9, {Speed: 2}]], // Drifting.
      [[1300, 0.97], [1320, 0.95], [1400, 0.9]], // Bow still toward Bainbridge.
      [[1300, 0.98, back], [1320, 0.97, back], [1400, 0.97, back]], // Under half a kilometer.
      [[1400, 0.9, back], [1400, 0.9, back], [1400, 0.9, back], [1400, 0.9, back]], // One stale position.
    ]) {
      const log = new WrongWayLog({directory: ''});
      play(log, [...out, ...steps, [1500, 1, {AtDock: true}]]);
      expect(log.list()).toMatchObject({crossings: 1, entries: []});
    }
  });

  test('a wrong destination the check did not catch is logged as missed', () => {
    const log = new WrongWayLog({directory: ''});
    play(log, [...out, [2400, 0.01, {AtDock: true}]]);
    expect(log.list().entries[0]).toMatchObject({result: 'missed', caughtAt: null, docked: 'P52'});
  });

  test('AtDock flickering at the dock is not a crossing', () => {
    const log = new WrongWayLog({directory: ''});
    play(log, [[0, 0.001], [10, 0, {AtDock: true}]]);
    expect(log.list()).toMatchObject({crossings: 0, entries: []});
  });

  test('changes nothing it reads, and bad data never throws', () => {
    const log = new WrongWayLog({directory: ''});
    const data = boat(0, 0.5);
    const before = JSON.stringify(data);
    log.record(data, T);
    expect(JSON.stringify(data)).toBe(before);
    expect(() => log.record({'sea-bi': {boatData: {boat1: null}}}, T)).not.toThrow();
    expect(() => log.record(null, T)).not.toThrow();
  });

  test('keeps the log across a restart', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wrong-way-'));
    const log = new WrongWayLog({directory});
    play(log, [...out, ...returning, [2400, 0.01, {AtDock: true}]]);
    expect(new WrongWayLog({directory}).list()).toEqual(log.list());
    fs.rmSync(directory, {recursive: true});
  });
});
