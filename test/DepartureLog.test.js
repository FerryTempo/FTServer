import fs from 'fs';
import os from 'os';
import path from 'path';
import DepartureLog from '../src/DepartureLog.js';

const T = 1798240000;
const date = (epoch) => (epoch ? `/Date(${epoch * 1000}-0800)/` : null);
const vessel = (stamp, atDock, leftDock = null) => ({
  VesselID: 37, VesselName: 'Wenatchee', InService: true, AtDock: atDock, LeftDock: date(leftDock),
  TimeStamp: date(stamp), ScheduledDeparture: date(T - 400), DepartingTerminalAbbrev: 'BBI',
  ArrivingTerminalAbbrev: 'P52',
});
const shown = (atDock) => ({'sea-bi': {boatData: {boat2: {VesselName: 'Wenatchee', AtDock: atDock}}}});

describe('DepartureLog', () => {
  test('a late WSF report with a backdated LeftDock reads as WSF\'s delay', () => {
    const log = new DepartureLog({directory: ''});
    log.record([vessel(T, true)], shown(true), T + 10);
    log.record([vessel(T, true)], shown(true), T + 145);
    log.record([vessel(T + 140, false, T + 5)], shown(false), T + 150);
    log.record([vessel(T + 150, false, T + 5)], shown(false), T + 160);
    expect(log.list()).toHaveLength(1);
    expect(log.list()[0]).toMatchObject({
      vessel: 'Wenatchee', from: 'BBI', lastDockedReceived: T + 10, leftDock: T + 5, leftDockRevised: null,
      seconds: {total: 145, betweenWsfReports: 140, wsfReportAge: 10, betweenPolls: 5, held: 0},
    });
  });

  test('our hold at the dock and a LeftDock that comes later are told apart', () => {
    const log = new DepartureLog({directory: ''});
    log.record([vessel(T, true)], shown(true), T + 5);
    log.record([vessel(T + 10, false)], shown(true), T + 15);
    log.record([vessel(T + 70, false, T + 8)], shown(false), T + 75);
    log.record([vessel(T + 80, false, T + 9)], shown(false), T + 85);
    expect(log.list()[0]).toMatchObject({
      undockedReceived: T + 15, leftDockReceived: T + 75, leftDock: T + 8, leftDockRevised: T + 9,
      shownDeparted: T + 75, seconds: {held: 60, betweenWsfReports: 10},
    });
  });

  test('a boat first seen underway is not logged, and bad data never throws', () => {
    const log = new DepartureLog({directory: ''});
    log.record([vessel(T, false, T - 60)], shown(false), T + 5);
    expect(log.list()).toEqual([]);
    expect(() => log.record(null, null, T)).not.toThrow();
  });

  test('changes neither input', () => {
    const log = new DepartureLog({directory: ''});
    for (const data of [[vessel(T, true)], [vessel(T + 10, false, T + 10)]]) {
      const output = shown(false);
      const before = JSON.stringify([data, output]);
      log.record(data, output, T + 15);
      expect(JSON.stringify([data, output])).toBe(before);
    }
  });

  test('keeps the newest departures, across a restart', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'departures-'));
    const log = new DepartureLog({directory, limit: 2});
    for (const start of [T, T + 1000, T + 2000]) {
      log.record([vessel(start, true)], shown(true), start + 5);
      log.record([vessel(start + 10, false, start + 10)], shown(false), start + 15);
    }
    const restored = new DepartureLog({directory, limit: 2}).list();
    expect(restored.map(({leftDock}) => leftDock)).toEqual([T + 2010, T + 1010]);
    fs.rmSync(directory, {recursive: true});
  });
});
