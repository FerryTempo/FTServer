import {
  gtfsInstant, lastDateOn, localParts, runsOnDay, sailingDayOf, sailingsOnDay, supersede, timetableCovers, timetableOn,
} from '../src/systems/SystemTimetable.js';
import {
  applyScheduleRuns,
  applySystemAlerts,
  buildSystemData,
  buildSystemReferenceSchedule,
  resetSystemState,
  systemTimetables,
  updatePositions,
  updateSystemMessage,
} from '../src/systems/SystemVessels.js';
import {parseKCWTFeed} from '../src/systems/KCWTFeed.js';
import {prefersSaved, replaceTimetable} from '../src/systems/TimetableRefresh.js';
import {getEpochSecondsFromWSDOT} from '../src/Utils.js';
import {isWsfRoute, systemRoutes, systemTerminals} from '../data/systems/SystemRoutes.js';

const NY = 'America/New_York';
const OLLIS = 368143050;
const SANDY_GROUND = 368143060;
const ST_GEORGE = {lat: 40.644169, lon: -74.072201};
const WHITEHALL = {lat: 40.70136, lon: -74.012666};
const MID_HARBOUR = {lat: 40.68565, lon: -74.032486};

// Wednesday 2 December 2026, a weekday, at a local (New York) time.
const at = (hhmm) => {
  const [hours, minutes] = hhmm.split(':').map(Number);
  return gtfsInstant('2026-12-02', (hours * 3600) + (minutes * 60), NY);
};
const position = (mmsi, place, time, speed = 0, heading = 0) => ({mmsi, ...place, time, speed, heading});
const boatRecord = (data, name) => data.vessels.find((vessel) => vessel.VesselName === name);
const localTime = (wsdot) => {
  const seconds = localParts(getEpochSecondsFromWSDOT(wsdot), NY).seconds;
  return `${String(Math.floor(seconds / 3600)).padStart(2, '0')}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}`;
};

describe('SystemTimetable', () => {
  test('a Staten Island weekday runs 117 sailings from 3:00 to 2:30 the next night', () => {
    const sailings = sailingsOnDay(systemTimetables.sif, 'sif', '2026-12-02');
    expect(sailings).toHaveLength(117);
    expect(sailings[0]).toMatchObject({from: 'STG', to: 'WHT', departure: at('03:00'), arrival: at('03:25')});
    expect(localParts(sailings[sailings.length - 1].departure, NY)).toMatchObject({date: '2026-12-03', seconds: 9000});
  });

  test('sailing days turn at 3:00 local', () => {
    expect(sailingDayOf(at('02:59'), NY)).toBe('2026-12-01');
    expect(sailingDayOf(at('03:00'), NY)).toBe('2026-12-02');
  });

  test('times keep their clock meaning across daylight saving', () => {
    // 14 March 2027: clocks go forward at 2:00.
    const sailings = sailingsOnDay(systemTimetables.sif, 'sif', '2027-03-14');
    expect(localParts(sailings[0].departure, NY).seconds).toBe(3 * 3600);
  });

  test('the Vashon Water Taxi runs weekdays only', () => {
    expect(sailingsOnDay(systemTimetables.kcwt, 'kcwt-vi', '2026-12-03').length).toBeGreaterThan(0);
    expect(sailingsOnDay(systemTimetables.kcwt, 'kcwt-vi', '2026-12-05')).toHaveLength(0);
  });
});

describe('SystemVessels', () => {
  beforeEach(() => resetSystemState());

  test('system routes are kept out of WSF-only code', () => {
    expect(isWsfRoute('sea-bi')).toBe(true);
    expect(isWsfRoute('sif')).toBe(false);
  });

  test('a running boat at the dock is on the next sailing; a spare is off duty', () => {
    // Ollis crosses in and docks at St. George at 7:52; Sandy Ground has sat there all morning.
    updatePositions('sif', [position(SANDY_GROUND, ST_GEORGE, at('06:00'))]);
    buildSystemData(at('06:00'));
    updatePositions('sif', [position(OLLIS, MID_HARBOUR, at('07:40'), 15, 225)]);
    buildSystemData(at('07:40'));
    updatePositions('sif', [position(OLLIS, ST_GEORGE, at('07:52')), position(SANDY_GROUND, ST_GEORGE, at('07:52'))]);
    const data = buildSystemData(at('07:53'));

    const ollis = boatRecord(data, 'SSG Michael H. Ollis');
    expect(ollis).toMatchObject({AtDock: true, DepartingTerminalAbbrev: 'STG', ArrivingTerminalAbbrev: 'WHT',
      OpRouteAbbrev: ['sif'], VesselPositionNum: 1, VesselWatchShutFlag: '0'});
    // Not the 7:45 that left before it docked: the 8:00.
    expect(localTime(ollis.ScheduledDeparture)).toBe('08:00');
    expect(boatRecord(data, 'Sandy Ground')).toMatchObject({ScheduledDeparture: null, VesselWatchShutFlag: '1'});
  });

  test('a boat stays on its sailing across the harbour and takes the next one at the far end', () => {
    updatePositions('sif', [position(OLLIS, MID_HARBOUR, at('07:40'), 15, 225)]);
    buildSystemData(at('07:40'));
    updatePositions('sif', [position(OLLIS, ST_GEORGE, at('07:52'))]);
    buildSystemData(at('07:53'));
    updatePositions('sif', [position(OLLIS, MID_HARBOUR, at('08:12'), 16, 45)]);
    const underway = boatRecord(buildSystemData(at('08:12')), 'SSG Michael H. Ollis');
    expect(underway).toMatchObject({AtDock: false, DepartingTerminalAbbrev: 'STG', ArrivingTerminalAbbrev: 'WHT'});
    expect(localTime(underway.ScheduledDeparture)).toBe('08:00');
    expect(localTime(underway.LeftDock)).toBe('08:12');

    updatePositions('sif', [position(OLLIS, WHITEHALL, at('08:27'))]);
    const docked = boatRecord(buildSystemData(at('08:28')), 'SSG Michael H. Ollis');
    expect(docked).toMatchObject({AtDock: true, DepartingTerminalAbbrev: 'WHT', ArrivingTerminalAbbrev: 'STG'});
    // Docked at 8:27: the 8:30 back (Staten Island turns around in about 5 minutes).
    expect(localTime(docked.ScheduledDeparture)).toBe('08:30');
  });

  test('a late boat keeps its sailing until it leaves', () => {
    updatePositions('sif', [position(OLLIS, MID_HARBOUR, at('07:40'), 15, 225)]);
    buildSystemData(at('07:40'));
    updatePositions('sif', [position(OLLIS, ST_GEORGE, at('07:52'))]);
    buildSystemData(at('07:53'));
    updatePositions('sif', [position(OLLIS, ST_GEORGE, at('08:10'))]);
    expect(localTime(boatRecord(buildSystemData(at('08:10')), 'SSG Michael H. Ollis').ScheduledDeparture)).toBe('08:00');
  });

  test('a spare that leaves takes the sailing that was due; the boat that held it takes the next', () => {
    const MARCHI = 366952870;
    // Newhouse docks at St. George at 12:52 for the 1:00; Marchi, a spare, has sat there all morning.
    updatePositions('sif', [position(MARCHI, ST_GEORGE, at('08:00'))]);
    buildSystemData(at('08:00'));
    updatePositions('sif', [position(OLLIS, MID_HARBOUR, at('12:40'), 15, 225)]);
    buildSystemData(at('12:40'));
    updatePositions('sif', [position(OLLIS, ST_GEORGE, at('12:52')), position(MARCHI, ST_GEORGE, at('12:52'))]);
    expect(localTime(boatRecord(buildSystemData(at('12:53')), 'SSG Michael H. Ollis').ScheduledDeparture)).toBe('13:00');

    // Marchi makes the 1:00, late; Ollis stays.
    updatePositions('sif', [position(MARCHI, MID_HARBOUR, at('13:07'), 15, 45), position(OLLIS, ST_GEORGE, at('13:07'))]);
    const data = buildSystemData(at('13:07'));
    expect(localTime(boatRecord(data, 'Sen. John J. Marchi').ScheduledDeparture)).toBe('13:00');
    expect(localTime(boatRecord(data, 'SSG Michael H. Ollis').ScheduledDeparture)).toBe('13:30');
  });

  test('a boat leaving with a sailing due is on it, not on the later one it was given', () => {
    const MARCHI = 366952870;
    // Ollis (arrived first) holds the 1:00; Marchi, docked 12:52, is given the 1:30. Marchi leaves 1:02.
    updatePositions('sif', [position(OLLIS, MID_HARBOUR, at('12:30'), 15, 225), position(MARCHI, MID_HARBOUR, at('12:40'), 15, 225)]);
    buildSystemData(at('12:40'));
    updatePositions('sif', [position(OLLIS, ST_GEORGE, at('12:45')), position(MARCHI, ST_GEORGE, at('12:52'))]);
    const docked = buildSystemData(at('12:53'));
    expect(localTime(boatRecord(docked, 'Sen. John J. Marchi').ScheduledDeparture)).toBe('13:30');
    updatePositions('sif', [position(MARCHI, MID_HARBOUR, at('13:02'), 15, 45), position(OLLIS, ST_GEORGE, at('13:02'))]);
    const data = buildSystemData(at('13:02'));
    expect(localTime(boatRecord(data, 'Sen. John J. Marchi').ScheduledDeparture)).toBe('13:00');
    expect(localTime(boatRecord(data, 'SSG Michael H. Ollis').ScheduledDeparture)).toBe('13:30');
  });

  test('a boat that has just left doesn\'t dock again on a stale position', () => {
    updatePositions('sif', [position(OLLIS, MID_HARBOUR, at('07:40'), 15, 225)]);
    buildSystemData(at('07:40'));
    updatePositions('sif', [position(OLLIS, ST_GEORGE, at('07:52'))]);
    buildSystemData(at('07:53'));
    const justOut = {lat: ST_GEORGE.lat + 0.0018, lon: ST_GEORGE.lon + 0.0012};
    updatePositions('sif', [{...position(OLLIS, {lat: 40.6475, lon: -74.0685}, at('08:02'), 9, 45), source: 'ais'}]);
    buildSystemData(at('08:02'));
    // A feed position stamped later but from before it left doesn't replace AIS's...
    updatePositions('sif', [{...position(OLLIS, ST_GEORGE, at('08:03')), source: 'feed'}]);
    expect(boatRecord(buildSystemData(at('08:03')), 'SSG Michael H. Ollis')).toMatchObject({AtDock: false});
    // ...and a slow position near the dock just after leaving isn't docking.
    updatePositions('sif', [{...position(OLLIS, justOut, at('08:04'), 1.5, 45), source: 'ais'}]);
    const record = boatRecord(buildSystemData(at('08:04')), 'SSG Michael H. Ollis');
    expect(record).toMatchObject({AtDock: false});
    expect(localTime(record.ScheduledDeparture)).toBe('08:00');
  });

  test('a boat the operator lists out of service is left out, whatever the source', () => {
    const DOC_MAYNARD = 338224000;
    const pier50 = {lat: 47.601166, lon: -122.33886};
    const seattleTime = gtfsInstant('2026-12-02', 10 * 3600, 'America/Los_Angeles');
    updatePositions('kcwt', [{...position(DOC_MAYNARD, pier50, seattleTime), inService: false, source: 'feed'}]);
    updatePositions('kcwt', [{...position(DOC_MAYNARD, pier50, seattleTime + 30), source: 'ais'}]);
    expect(buildSystemData(seattleTime + 30).vessels).toHaveLength(0);
  });

  test('a boat off its berth isn\'t leaving until it\'s clear of the dock or moving; then it left when it first moved', () => {
    // Lady Swift at Bremerton, 2 December 2026: 36 seconds after docking, a report off the berth took the 8:05.
    const LADY_SWIFT = 'LdySwft';
    const bff = {lat: systemTerminals.BFF.lat, lon: systemTerminals.BFF.lon};
    const kitsap = (hhmmss) => {
      const [hours, minutes, seconds = 0] = hhmmss.split(':').map(Number);
      return gtfsInstant('2026-12-02', (hours * 3600) + (minutes * 60) + seconds, 'America/Los_Angeles');
    };
    const report = (place, hhmmss, speed) =>
      updatePositions('kff', [{vehicleId: LADY_SWIFT, ...place, time: kitsap(hhmmss), speed, heading: 90, source: 'feed'}]);
    const lady = (hhmmss) => boatRecord(buildSystemData(kitsap(hhmmss)), 'Lady Swift');
    const local = (wsdot) => {
      const seconds = localParts(getEpochSecondsFromWSDOT(wsdot), 'America/Los_Angeles').seconds;
      return `${String(Math.floor(seconds / 3600)).padStart(2, '0')}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}`;
    };
    const offBerth = {lat: bff.lat + 0.0042, lon: bff.lon};
    report(bff, '07:30', 20);
    report(bff, '07:50:54', 0.5);
    expect(lady('07:50:54')).toMatchObject({AtDock: true});
    // Off the berth, slow: still docked, and the 8:05 isn't taken.
    report(offBerth, '07:51:30', 3.5);
    expect(lady('07:51:30')).toMatchObject({AtDock: true});
    report(bff, '07:52:25', 0.3);
    expect(lady('07:52:25')).toMatchObject({AtDock: true});
    // Its real departure: off the berth at 8:06:30, clear at speed a little later. It left at 8:06:30, on the 8:05.
    report(offBerth, '08:06:30', 4);
    expect(lady('08:06:30')).toMatchObject({AtDock: true});
    report({lat: bff.lat + 0.006, lon: bff.lon + 0.012}, '08:07:10', 20);
    const left = lady('08:07:10');
    expect(left).toMatchObject({AtDock: false});
    expect(local(left.ScheduledDeparture)).toBe('08:05');
    expect(getEpochSecondsFromWSDOT(left.LeftDock)).toBe(kitsap('08:06:30'));
  });

  test('a boat listed out of service is shown while it runs sailings, and left out again after', () => {
    // King County lists Spirit of Kingston out of service while it runs West Seattle (1 December 2026).
    const SPIRIT_OF_KINGSTON = 338754000;
    const terminal = (abbrev) => ({lat: systemTerminals[abbrev].lat, lon: systemTerminals[abbrev].lon});
    const seattle = (hhmm) => {
      const [hours, minutes] = hhmm.split(':').map(Number);
      return gtfsInstant('2026-12-02', (hours * 3600) + (minutes * 60), 'America/Los_Angeles');
    };
    const report = (place, hhmm, speed = 0, heading = 0) =>
      updatePositions('kcwt', [{...position(SPIRIT_OF_KINGSTON, place, seattle(hhmm), speed, heading), inService: false,
        source: 'feed'}]);
    const spirit = (hhmm) => boatRecord(buildSystemData(seattle(hhmm)), 'Spirit of Kingston');
    const local = (wsdot) => {
      const seconds = localParts(getEpochSecondsFromWSDOT(wsdot), 'America/Los_Angeles').seconds;
      return `${String(Math.floor(seconds / 3600)).padStart(2, '0')}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}`;
    };

    // At Seacrest with no sailing near: left out.
    report(terminal('SCR'), '16:00');
    expect(spirit('16:00')).toBeUndefined();
    // No running boat can make the 4:25, so it has it, and leaves on it.
    report(terminal('SCR'), '16:16');
    expect(spirit('16:16')).toMatchObject({AtDock: true, OpRouteAbbrev: ['kcwt-ws'], VesselWatchShutFlag: '0'});
    expect(local(spirit('16:16').ScheduledDeparture)).toBe('16:25');
    report({lat: 47.5881, lon: -122.3734}, '16:28', 23, 60);
    expect(spirit('16:28')).toMatchObject({AtDock: false, OpRouteAbbrev: ['kcwt-ws']});
    expect(local(spirit('16:28').ScheduledDeparture)).toBe('16:25');
    // At Pier 50 it stays, and takes the next sailing back.
    report(terminal('P50'), '16:40');
    expect(local(spirit('16:40').ScheduledDeparture)).toBe('16:45');
    // Long after its last sailing, idle at the dock: left out again.
    report({lat: systemTerminals.SCR.lat + 0.0005, lon: systemTerminals.SCR.lon}, '23:30');
    expect(spirit('23:30')).toBeUndefined();
  });

  test('a trip a feed still reports after it was due in decides nothing: a boat at its layover is laid up', () => {
    // Solano, 2 December 2026: on the 8:45 Kingston to Pier 50 (trip 582020, due 9:24), then to a layover berth
    // 1.8 km south-west of Pier 50, still reporting that trip.
    const kitsap = (hhmm) => {
      const [hours, minutes] = hhmm.split(':').map(Number);
      return gtfsInstant('2026-12-02', (hours * 3600) + (minutes * 60), 'America/Los_Angeles');
    };
    const pier50 = {lat: systemTerminals.P50.lat, lon: systemTerminals.P50.lon};
    const layover = {lat: 47.58796, lon: -122.35326};
    const report = (place, hhmm, speed) => updatePositions('kff', [{vehicleId: 'Solano', ...place, time: kitsap(hhmm),
      speed, heading: 200, routeHint: 'kff-ki', tripId: '582020', source: 'feed'}]);
    report(pier50, '09:26', 0);
    expect(boatRecord(buildSystemData(kitsap('09:26')), 'Solano')).toMatchObject({AtDock: true});
    report({lat: 47.5957, lon: -122.3523}, '09:45', 5);
    buildSystemData(kitsap('09:45'));
    report(layover, '10:00', 0);
    buildSystemData(kitsap('10:00'));
    report(layover, '10:25', 0);
    expect(boatRecord(buildSystemData(kitsap('10:25')), 'Solano')).toBeUndefined();
  });

  test('with AIS minutes apart, one slow report near a dock docks a boat, and a missed round trip is caught', () => {
    // Guy V. Molinari, 2 December 2026 (New York): left Whitehall 12:35 on the 12:30; its next reports were at
    // Whitehall at 13:34 (0.21 km, 2.5 knots) and leaving at 13:36: a whole round trip unseen.
    const MOLINARI = 366952790;
    const wht = (km, speed, time) => position(MOLINARI, {lat: WHITEHALL.lat - (km / 111), lon: WHITEHALL.lon}, at(time), speed, 215);
    const molinari = (time) => boatRecord(buildSystemData(at(time)), 'Guy V. Molinari');
    updatePositions('sif', [position(MOLINARI, WHITEHALL, at('12:28'))]);
    buildSystemData(at('12:28'));
    updatePositions('sif', [wht(0.9, 14, '12:36')]);
    expect(localTime(molinari('12:36').ScheduledDeparture)).toBe('12:30');
    updatePositions('sif', [position(MOLINARI, MID_HARBOUR, at('12:45'), 15, 215)]);
    buildSystemData(at('12:45'));
    // At Whitehall again at 2.5 knots: docked.
    updatePositions('sif', [wht(0.21, 2.5, '13:34')]);
    expect(molinari('13:34')).toMatchObject({AtDock: true, DepartingTerminalAbbrev: 'WHT'});
    // Leaving: on the 13:30.
    updatePositions('sif', [wht(0.8, 13.5, '13:36')]);
    const left = molinari('13:36');
    expect(left).toMatchObject({AtDock: false});
    expect(localTime(left.ScheduledDeparture)).toBe('13:30');
  });

  test('a boat underway over two crossings with no dock seen is on the sailing due where it came from', () => {
    const MOLINARI = 366952790;
    const molinari = (time) => boatRecord(buildSystemData(at(time)), 'Guy V. Molinari');
    updatePositions('sif', [position(MOLINARI, WHITEHALL, at('12:28'))]);
    buildSystemData(at('12:28'));
    updatePositions('sif', [position(MOLINARI, {lat: WHITEHALL.lat - 0.008, lon: WHITEHALL.lon}, at('12:36'), 14, 215)]);
    buildSystemData(at('12:36'));
    // No report near either dock until 13:40, mid-harbour, heading for St. George again.
    updatePositions('sif', [position(MOLINARI, MID_HARBOUR, at('13:40'), 15, 215)]);
    const record = molinari('13:40');
    expect(record).toMatchObject({AtDock: false, DepartingTerminalAbbrev: 'WHT'});
    expect(localTime(record.ScheduledDeparture)).toBe('13:30');
  });

  test('moving between berths isn\'t leaving: only progress toward the other terminal is', () => {
    // Marchi at St. George, 2 December 2026 (its AIS): up to 1.02 km out at 9.7 knots, never more than 0.15 km
    // closer to Whitehall, back at 14:27; then its real departure at 14:39:35, 0.93 km closer.
    const MARCHI = 366952870;
    const report = ([hhmmss, lat, lon, speed]) => {
      const time = at(hhmmss.slice(0, 5)) + Number(hhmmss.slice(6));
      updatePositions('sif', [position(MARCHI, {lat, lon}, time, speed, 90)]);
      return boatRecord(buildSystemData(time), 'Sen. John J. Marchi');
    };
    report(['14:10:11', 40.64274, -74.07141, 0]);
    expect(report(['14:12:20', 40.64274, -74.07141, 0])).toMatchObject({AtDock: true, DepartingTerminalAbbrev: 'STG'});
    for (const move of [
      ['14:15:21', 40.64275, -74.07114, 0.4],
      ['14:16:51', 40.64292, -74.07028, 5.1],
      ['14:17:25', 40.64316, -74.06793, 9],
      ['14:19:25', 40.64119, -74.06523, 1.1],
      ['14:21:19', 40.63744, -74.06395, 6.4],
      ['14:24:46', 40.64316, -74.06738, 9.7],
      ['14:27:29', 40.64383, -74.07096, 2],
      ['14:28:00', 40.64370, -74.07155, 0.2],
    ]) {
      expect(report(move)).toMatchObject({AtDock: true, DepartingTerminalAbbrev: 'STG'});
    }
    const left = report(['14:39:35', 40.64801, -74.06037, 12.2]);
    expect(left).toMatchObject({AtDock: false, DepartingTerminalAbbrev: 'STG'});
    expect(localTime(left.ScheduledDeparture)).toBe('14:30');
  });

  test('with the due sailing taken, a boat is on the nearer of it and the next, so one error doesn\'t shift the rest', () => {
    // St. George, 2 December 2026: the 14:00 went to a boat that left at 13:51; Molinari left at 14:06 and was put
    // on the 14:30, and every later departure there shifted one sailing on.
    const record = (time, name) => boatRecord(buildSystemData(at(time)), name);
    const MARCHI = 366952870;
    updatePositions('sif', [position(MARCHI, ST_GEORGE, at('13:20')), position(OLLIS, ST_GEORGE, at('13:20')),
      position(SANDY_GROUND, ST_GEORGE, at('13:20'))]);
    buildSystemData(at('13:20'));
    updatePositions('sif', [position(MARCHI, MID_HARBOUR, at('13:32'), 15, 30)]);
    expect(localTime(record('13:32', 'Sen. John J. Marchi').ScheduledDeparture)).toBe('13:30');
    updatePositions('sif', [position(OLLIS, MID_HARBOUR, at('13:58'), 15, 30)]);
    expect(localTime(record('13:58', 'SSG Michael H. Ollis').ScheduledDeparture)).toBe('14:00');
    updatePositions('sif', [position(SANDY_GROUND, MID_HARBOUR, at('14:06'), 15, 30)]);
    expect(localTime(record('14:06', 'Sandy Ground').ScheduledDeparture)).toBe('14:00');
  });

  test('stale or far-off boats are left out', () => {
    updatePositions('sif', [position(OLLIS, ST_GEORGE, at('07:00'))]);
    expect(buildSystemData(at('07:25')).vessels).toHaveLength(1);
    expect(buildSystemData(at('08:00')).vessels).toHaveLength(0);
    updatePositions('sif', [position(OLLIS, {lat: 40.6, lon: -74.2}, at('08:00'))]);
    expect(buildSystemData(at('08:00')).vessels).toHaveLength(0);
  });

  test('schedules come in WSDOT shape for the sailing day', () => {
    const {schedules} = buildSystemData(at('12:00'));
    const fromStGeorge = schedules.sif.TerminalCombos.find((combo) => combo.DepartingTerminalID === 9101);
    expect(fromStGeorge.ArrivingTerminalID).toBe(9102);
    expect(fromStGeorge.Times).toHaveLength(58);
    expect(getEpochSecondsFromWSDOT(fromStGeorge.Times[0].DepartingTime)).toBe(at('03:00'));
  });

  test('the reference schedule has weekday and weekend groups per direction', () => {
    const schedule = buildSystemReferenceSchedule('sif', at('12:00'));
    expect(schedule.SailingGroups.map((group) => [group.SailingDescription, group.DayOpDescription])).toEqual([
      ['Leave St. George', 'Weekdays'],
      ['Leave St. George', 'Saturday, Sunday & Holidays'],
      ['Leave Whitehall', 'Weekdays'],
      ['Leave Whitehall', 'Saturday, Sunday & Holidays'],
    ]);
    expect(schedule.SailingGroups[0].Journs[0].TerminalTimes[0].TimeDisplay).toBe('03:00');
    expect(buildSystemReferenceSchedule('sea-bi', at('12:00'))).toBeNull();
  });

  test('the Water Taxi message becomes a route alert unless routine', () => {
    const feed = {
      timestamp: '12/2/2026 9:24:34 AM',
      custmsgtitle: 'Water Taxi Alert',
      custmsgtxt: 'All vessels on time departures',
      vessellist: [
        {system: 'KCM', mmsi: 338224000, lat: 47.6, lon: -122.34, speed: 0.1, head: 60,
          datetime: '12/2   09:24', inservice: 'True', route: 'WS-SEA'},
        {system: 'WSF', mmsi: 366749710, lat: 47.6, lon: -122.34, speed: 0, head: 0,
          datetime: '12/2   09:24', inservice: 'True', route: 'SEA-BI'},
      ],
    };
    const routine = parseKCWTFeed(feed);
    expect(routine.message).toBeNull();
    expect(routine.positions).toHaveLength(1);
    expect(routine.positions[0]).toMatchObject({mmsi: 338224000, routeHint: 'kcwt-ws', inService: true,
      time: gtfsInstant('2026-12-02', (9 * 3600) + (24 * 60), 'America/Los_Angeles')});

    const {message} = parseKCWTFeed({...feed, custmsgtxt: 'Vashon sailings delayed 20 minutes'});
    updateSystemMessage('kcwt', message);
    const ferryTempoData = {'kcwt-ws': {RouteAlerts: []}, 'kcwt-vi': {RouteAlerts: []}};
    applySystemAlerts(ferryTempoData);
    expect(ferryTempoData['kcwt-vi'].RouteAlerts).toEqual([expect.objectContaining({
      Title: 'Water Taxi Alert', Text: 'Vashon sailings delayed 20 minutes', AffectedRouteIDs: ['kcwt-ws', 'kcwt-vi'],
    })]);
  });
});

describe('Reference schedules by date', () => {
  const pacific = (day, hours = 12) => gtfsInstant(day, hours * 3600, 'America/Los_Angeles');
  const localDay = (departure) => sailingDayOf(departure, 'America/Los_Angeles');
  const daysOf = (departures) => [...new Set(departures.map(localDay))];

  test('San Francisco Bay Ferry has no sailings on Christmas or New Year\'s Day', () => {
    // Weekend boats from San Francisco call at Alameda first: only Oakland's are direct.
    const {DatedDepartures: {OAK}} = buildSystemReferenceSchedule('sfb-oak', pacific('2026-12-20'));
    const {DatedDepartures: {RCH, FBG}} = buildSystemReferenceSchedule('sfb-ri', pacific('2026-12-20'));
    for (const departures of [OAK, RCH, FBG]) {
      expect(daysOf(departures)).toContain('2026-12-24');
      expect(daysOf(departures)).not.toContain('2026-12-25');
      expect(daysOf(departures)).toContain('2026-12-26');
      expect(daysOf(departures)).not.toContain('2027-01-01');
      expect(daysOf(departures)).toContain('2027-01-02');
    }
  });

  test('the Alameda Short Hop has no Mondays, and its Friday times are the weekend\'s', () => {
    const {DatedDepartures: {ALS}} = buildSystemReferenceSchedule('sfb-sh', pacific('2026-12-02'));
    const timesOn = (day) => ALS.filter((departure) => localDay(departure) === day)
        .map((departure) => localParts(departure, 'America/Los_Angeles').seconds);
    expect(timesOn('2026-12-07')).toEqual([]);
    expect(timesOn('2026-12-04')).toEqual(timesOn('2026-12-05'));
    expect(timesOn('2026-12-04')).not.toEqual(timesOn('2026-12-03'));
  });

  test('a holiday isn\'t the usual weekday', () => {
    // Friday, December 25: the West Seattle Water Taxi runs its Sunday schedule.
    const timesOn = (day) => sailingsOnDay(systemTimetables.kcwt, 'kcwt-ws', day).length;
    expect(timesOn('2026-12-25')).toBeLessThan(timesOn('2026-12-24'));
    const groups = (day) => buildSystemReferenceSchedule('kcwt-ws', pacific(day)).SailingGroups
        .filter((group) => group.DayOpDescription === 'Weekdays').map((group) => group.Journs.length);
    expect(groups('2026-12-25')).toEqual([17, 17]);
    expect(groups('2026-12-25')).toEqual(groups('2026-12-01'));
  });
});

describe('Schedule runs', () => {
  const routesOf = (systemId) => Object.keys(systemRoutes).filter((routeId) => systemRoutes[routeId].system === systemId);

  test('every sailing on every route has a run whose sailings join up, with no boat seen', () => {
    resetSystemState();
    for (const [systemId, timetable] of Object.entries(systemTimetables)) {
      for (const day of ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05']) {
        const runs = runsOnDay(timetable, routesOf(systemId), day);
        for (const routeId of routesOf(systemId)) {
          expect(runs[routeId]).toHaveLength(sailingsOnDay(timetable, routeId, day).length);
          const last = {};
          for (const sailing of runs[routeId]) {
            expect(sailing.run).toBeGreaterThan(0);
            if (last[sailing.run]) {
              expect(last[sailing.run].to).toBe(sailing.from);
              expect(sailing.departure).toBeGreaterThanOrEqual(last[sailing.run].arrival);
            }
            last[sailing.run] = sailing;
          }
        }
      }
    }
  });

  test('West Seattle\'s weekday is two unbroken strings, morning and afternoon', () => {
    const {'kcwt-ws': sailings} = runsOnDay(systemTimetables.kcwt, routesOf('kcwt'), '2026-11-30');
    expect(sailings).toHaveLength(34);
    expect([1, 2].map((run) => sailings.filter((sailing) => sailing.run === run).length)).toEqual([12, 22]);
  });

  test('a run ends where its block goes to another route, and one without a block is its own', () => {
    const row = (route, block, from, hour, to) => [route, 'daily', block, from, hour * 3600, to, (hour * 3600) + 600, null];
    const runs = runsOnDay({
      system: 'test', timeZone: NY, feedVersion: 'runs', validFrom: '2026-01-01', validThru: '2026-12-31',
      services: {daily: {days: [1, 1, 1, 1, 1, 1, 1], start: '2026-01-01', end: '2026-12-31', add: [], remove: []}},
      trips: [
        row('r', 'x', 'A', 8, 'B'), row('r', 'x', 'B', 9, 'A'), row('s', 'x', 'A', 10, 'C'), row('s', 'x', 'C', 11, 'A'),
        row('r', 'x', 'A', 12, 'B'), row('r', null, 'A', 13, 'B'), row('r', null, 'B', 14, 'A'),
      ],
    }, ['r', 's'], '2026-12-02');
    expect(runs.r.map(({run}) => run)).toEqual([1, 1, 2, 3, 4]);
    expect(runs.s.map(({run}) => run)).toEqual([1, 1]);
  });

  test('ports list today\'s and tomorrow\'s runs, whatever boats are seen', () => {
    resetSystemState();
    const portData = () => ({portWN: {TerminalID: 9001}, portES: {TerminalID: 9003}});
    const data = {'kcwt-ws': {portData: portData()}, 'sea-bi': {portData: portData()}};
    // Friday: Saturday's timetable follows.
    const friday = gtfsInstant('2026-12-04', 6 * 3600, 'America/Los_Angeles');
    applyScheduleRuns(data, friday);
    const {portWN, portES} = data['kcwt-ws'].portData;
    expect(portES.PortScheduleRuns[0]).toEqual([gtfsInstant('2026-12-04', (5 * 3600) + 3300, 'America/Los_Angeles'), 1]);
    expect(portWN.PortScheduleRuns).toHaveLength(17 + 11);
    expect(portES.PortScheduleRuns).toHaveLength(17 + 11);
    expect(new Set(portES.PortScheduleRuns.map(([, run]) => run))).toEqual(new Set([1, 2, 1001]));
    expect(data['sea-bi'].portData.portWN.PortScheduleRuns).toBeUndefined();
  });
});

describe('TimetableRefresh', () => {
  const version = (feedVersion, start, end, routes) => ({
    system: 'test', timeZone: NY, feedVersion, validFrom: start, validThru: end,
    services: {daily: {days: [1, 1, 1, 1, 1, 1, 1], start, end, add: [], remove: []}},
    trips: routes.map((route) => [route, 'daily', null, 'A', 36000, 'B', 36600, null]),
  });
  const today = '2026-12-01';
  const current = version('current', '2026-09-13', '2026-12-12', ['r', 's']);
  const partial = version('partial', '2026-11-20', '2027-03-13', ['r']);

  test('an unchanged or empty timetable, or a partial one ending no later, is refused', () => {
    expect(replaceTimetable(current, JSON.parse(JSON.stringify(current)), today)).toEqual({refused: 'unchanged'});
    expect(replaceTimetable(current, {...current, trips: []}, today)).toEqual({refused: 'no trips'});
    expect(replaceTimetable(current, {...partial, validThru: '2026-12-12'}, today))
        .toEqual({refused: 'no trips for s'});
  });

  test('one missing a route waits until the one in use ends, then costs only that route', () => {
    const {timetable, missing} = replaceTimetable(current, partial, today);
    expect(missing).toEqual(['s']);
    const counts = (day) => ['r', 's'].map((route) => sailingsOnDay(timetable, route, day).length);
    expect(counts('2026-12-12')).toEqual([1, 1]);
    expect(counts('2026-12-13')).toEqual([1, 0]);
    expect(lastDateOn(timetable, today)).toBe('2026-12-12');
    expect(replaceTimetable(timetable, partial, today)).toEqual({refused: 'unchanged'});
  });

  test('another partial version is held too; a complete one replaces it at once', () => {
    const {timetable} = replaceTimetable(current, partial, today);
    const again = replaceTimetable(timetable, {...partial, feedVersion: 'again'}, '2026-12-02').timetable;
    expect(again).toMatchObject({feedVersion: 'again', startsOn: '2026-12-13', previous: {feedVersion: 'current'}});
    const complete = version('complete', '2026-11-20', '2027-03-13', ['r', 's']);
    expect(replaceTimetable(again, complete, '2026-12-02').timetable).toEqual(complete);
  });

  test('one missing a route a waiting timetable has is refused', () => {
    const waiting = replaceTimetable(current, version('next', '2026-12-13', '2027-03-13', ['r', 's']), today).timetable;
    expect(replaceTimetable(waiting, partial, today)).toEqual({refused: 'no trips for s'});
  });

  test('once the one in use has run out, a partial one starts at once', () => {
    expect(timetableOn(replaceTimetable(current, partial, '2026-12-20').timetable, '2026-12-20').feedVersion)
        .toBe('partial');
  });

  test('after a restart a saved partial timetable is kept, unless the bundled one adds a route now', () => {
    const {timetable: saved} = replaceTimetable(current, partial, today);
    expect(prefersSaved(current, saved, today)).toBe(true);
    expect(prefersSaved(current, saved, '2026-12-13')).toBe(true);
    const withNewRoute = version('bundled', '2026-09-13', '2026-12-12', ['r', 's', 'new']);
    expect(prefersSaved(withNewRoute, saved, today)).toBe(false);
    expect(prefersSaved(version('longer', '2026-12-13', '2027-06-01', ['r']), saved, '2026-12-13')).toBe(false);
  });
});

describe('Timetable changeover', () => {
  // A daily 10:00 and a 24:30 (the next morning's 0:30), an hour later in each version.
  const timetable = (feedVersion, start, end, shift = 0) => ({
    system: 'test', timeZone: NY, feedVersion, validFrom: start, validThru: end,
    services: {daily: {days: [1, 1, 1, 1, 1, 1, 1], start, end, add: [], remove: []}},
    trips: [36000, 88200].map((time) => ['r', 'daily', null, 'A', time + shift, 'B', time + shift + 600, null]),
  });
  const hours = (timetables, day) => sailingsOnDay(timetables, 'r', day)
      .map((sailing) => localParts(sailing.departure, NY).seconds / 3600);
  const old = timetable('old', '2026-09-13', '2026-12-12');
  const next = timetable('next', '2026-12-13', '2027-03-13', 3600);

  test('the old timetable runs until the new one starts, its last night included', () => {
    const both = supersede(old, next, '2026-12-01');
    expect(hours(both, '2026-12-01')).toEqual([10, 0.5]);
    expect(hours(both, '2026-12-12')).toEqual([10, 0.5]);
    expect(hours(both, '2026-12-13')).toEqual([11, 1.5]);
    expect(timetableCovers(both, '2026-12-01')).toBe(true);
    expect(timetableCovers(both, '2026-12-13')).toBe(true);
    expect([lastDateOn(both, '2026-12-01'), lastDateOn(both, '2026-12-13')]).toEqual(['2026-12-12', '2027-03-13']);
  });

  test('an overlap ends the old one early; a gap between the two stays empty', () => {
    expect(lastDateOn(supersede(old, timetable('early', '2026-12-06', '2027-03-13'), '2026-12-01'), '2026-12-01'))
        .toBe('2026-12-05');
    const late = supersede(old, timetable('late', '2026-12-20', '2027-03-13'), '2026-12-01');
    expect(lastDateOn(late, '2026-12-01')).toBe('2026-12-12');
    expect(timetableCovers(late, '2026-12-15')).toBe(false);
  });

  test('a feed dated from today whose services start later waits for them', () => {
    const published = {...next, validFrom: '2026-12-01'};
    expect(timetableOn(supersede(old, published, '2026-12-01'), '2026-12-12').feedVersion).toBe('old');
  });

  test('a new version of a waiting timetable replaces it, and keeps the one in use', () => {
    const revised = supersede(supersede(old, next, '2026-12-01'), timetable('revised', '2026-12-20', '2027-03-13'),
        '2026-12-02');
    expect(revised.previous).toEqual(old);
  });

  test('replacing a timetable on its first day keeps the night before; after that, nothing', () => {
    const both = supersede(old, next, '2026-12-01');
    const firstDay = supersede(both, {...next, feedVersion: 'fixed'}, '2026-12-13');
    expect(timetableOn(firstDay, '2026-12-12').feedVersion).toBe('old');
    expect(timetableOn(firstDay, '2026-12-13').feedVersion).toBe('fixed');
    expect(supersede(both, {...next, feedVersion: 'fixed'}, '2026-12-14').previous).toBeUndefined();
    const later = supersede(both, timetable('later', '2026-12-20', '2027-03-13'), '2026-12-13');
    expect(['2026-12-12', '2026-12-13', '2026-12-20'].map((day) => timetableOn(later, day).feedVersion))
        .toEqual(['old', 'next', 'later']);
  });

  test('a changed feed with the same version isn\'t read from the old one\'s cached days', () => {
    expect(hours(old, '2026-12-05')).toEqual([10, 0.5]);
    expect(hours(timetable('old', '2026-09-13', '2026-12-12', 3600), '2026-12-05')).toEqual([11, 1.5]);
  });

  test('the reference schedule ends the day before a waiting timetable starts', () => {
    const current = systemTimetables.kcwt;
    const start = '2026-12-13';
    const waiting = {...current, feedVersion: 'next', validFrom: start};
    try {
      systemTimetables.kcwt = supersede(current, waiting, '2026-12-02');
      const schedule = buildSystemReferenceSchedule('kcwt-ws', at('12:00'));
      expect(schedule.FeedVersion).toBe(current.feedVersion);
      expect(schedule.SailingGroups[0].ActiveDateRanges).toEqual([{
        DateFrom: Date.parse(`${current.validFrom}T12:00:00Z`) / 1000,
        DateThru: Date.parse('2026-12-12T12:00:00Z') / 1000,
      }]);
    } finally {
      systemTimetables.kcwt = current;
    }
  });
});

describe('GtfsRealtimeAlerts', () => {
  // Minimal protobuf encoding for a test FeedMessage.
  const varint = (value) => {
    const bytes = [];
    do {
      let byte = value % 128;
      value = Math.floor(value / 128);
      if (value) byte |= 0x80;
      bytes.push(byte);
    } while (value);
    return Buffer.from(bytes);
  };
  const field = (number, value) => typeof value === 'number' ?
    Buffer.concat([varint(number * 8), varint(value)]) :
    Buffer.concat([varint((number * 8) + 2), varint(value.length), value]);
  const text = (string) => field(1, Buffer.concat([field(1, Buffer.from(string)), field(2, Buffer.from('en'))]));

  test('alerts naming a Water Taxi route reach that route while active', async () => {
    const {decodeAlerts, activeAlertsByRoute} = await import('../src/systems/GtfsRealtime.js');
    const alert = Buffer.concat([
      field(1, Buffer.concat([field(1, 1000), field(2, 2000)])),
      field(5, field(2, Buffer.from('100337'))),
      field(10, text('Vashon Water Taxi cancelled')),
      field(11, text('The 5:30 PM sailing is cancelled.')),
    ]);
    const feed = Buffer.concat([field(1, Buffer.alloc(0)), field(2, Buffer.concat([field(1, Buffer.from('a1')), field(5, alert)]))]);
    const alerts = decodeAlerts(feed);
    expect(alerts).toEqual([{id: 'a1', routeIds: ['100337'], periods: [{start: 1000, end: 2000}],
      title: 'Vashon Water Taxi cancelled', text: 'The 5:30 PM sailing is cancelled.'}]);
    const routes = {'100336': 'kcwt-ws', '100337': 'kcwt-vi'};
    expect(activeAlertsByRoute(alerts, routes, 1500)).toEqual({'kcwt-vi': [{title: 'Vashon Water Taxi cancelled',
      text: 'The 5:30 PM sailing is cancelled.'}]});
    expect(activeAlertsByRoute(alerts, routes, 2500)).toEqual({});
  });
});

describe('dead reckoning', () => {
  test('a boat underway moves along the route between reports, stopping short of the far dock', async () => {
    const {deadReckoned} = await import('../src/systems/SystemVessels.js');
    const report = {lat: 40.645466, lon: -74.069527, speed: 15, time: 1000};
    expect(deadReckoned('sif', 'STG', report, 1010)).toEqual([report.lat, report.lon]);
    const fiveMinutes = deadReckoned('sif', 'STG', report, 1300);
    // 15 knots for 5 minutes is about 2.3 km towards Whitehall (north-east).
    expect(fiveMinutes[0]).toBeGreaterThan(report.lat + 0.012);
    expect(fiveMinutes[1]).toBeGreaterThan(report.lon);
    const anHour = deadReckoned('sif', 'STG', report, 4600);
    expect(anHour[0]).toBeLessThan(40.70136);
  });
});

describe('SystemPass', () => {
  const logger = {info: () => {}, error: () => {}};

  test('the systems\' routes are merged in from their own pass', async () => {
    const {mergeSystemPass} = await import('../src/systems/SystemPass.js');
    const wsf = {'sea-bi': {boatData: {boat1: {}}}, 'sif': {boatData: {}}};
    const process = () => ({'sea-bi': {boatData: {}}, 'sif': {boatData: {boat2: {}}}, 'kcwt-ws': {boatData: {}}, 'kcwt-vi': {boatData: {}}});
    mergeSystemPass(wsf, null, 1796000000, process, logger);
    expect(wsf['sea-bi']).toEqual({boatData: {boat1: {}}});
    expect(wsf['sif'].boatData).toEqual({boat2: {}});
  });

  test('a failure leaves WSF\'s update and keeps the systems\' last data', async () => {
    const {mergeSystemPass} = await import('../src/systems/SystemPass.js');
    const errors = [];
    const wsf = {'sea-bi': {boatData: {boat1: {}}}, 'sif': {boatData: {}}};
    const previous = {'sif': {boatData: {boat5: {}}}};
    const vessels = mergeSystemPass(wsf, previous, 1796000000, () => {
      throw new Error('boom');
    }, {info: () => {}, error: (message) => errors.push(message)});
    expect(vessels).toEqual([]);
    expect(wsf['sea-bi']).toEqual({boatData: {boat1: {}}});
    expect(wsf['sif']).toEqual({boatData: {boat5: {}}});
    expect(errors).toHaveLength(1);
  });
});

describe('Kitsap', () => {
  beforeEach(() => resetSystemState());
  const seattle = 'America/Los_Angeles';
  // Wednesday 2 December 2026.
  const at = (hhmm) => {
    const [hours, minutes] = hhmm.split(':').map(Number);
    return gtfsInstant('2026-12-02', (hours * 3600) + (minutes * 60), seattle);
  };
  const BREMERTON = {lat: 47.561679, lon: -122.622932};

  test('feed IDs find the boats; buses don\'t', async () => {
    const {boatForFeedId, systemFleets} = await import('../data/systems/SystemFleets.js');
    expect(boatForFeedId(systemFleets.kff, 'LdySwft').name).toBe('Lady Swift');
    expect(boatForFeedId(systemFleets.kff, 'RP1').name).toBe('Rich Passage 1');
    expect(boatForFeedId(systemFleets.kff, 'Cmdr').name).toBe('Commander');
    expect(boatForFeedId(systemFleets.kff, '3530E')).toBeNull();
  });

  test('a boat reporting its trip is on that sailing and route', () => {
    const sailings = sailingsOnDay(systemTimetables.kff, 'kff-br', '2026-12-02').filter((sailing) => sailing.from === 'BFF');
    const second = sailings[1];
    // Lady Swift at Bremerton reporting the second Bremerton sailing's trip: that sailing, though the
    // first is still due.
    updatePositions('kff', [{vehicleId: 'LdySwft', ...BREMERTON, speed: 0, heading: 0, time: sailings[0].departure - 600,
      routeHint: 'kff-br', tripId: second.tripId, source: 'feed'}]);
    const record = boatRecord(buildSystemData(sailings[0].departure - 600), 'Lady Swift');
    expect(record).toMatchObject({OpRouteAbbrev: ['kff-br'], DepartingTerminalAbbrev: 'BFF', ArrivingTerminalAbbrev: 'P50'});
    expect(getEpochSecondsFromWSDOT(record.ScheduledDeparture)).toBe(second.departure);
  });

  test('Commander, on AIS only, at Southworth runs the Southworth route', () => {
    const southworth = {lat: systemTerminals.SFF.lat, lon: systemTerminals.SFF.lon};
    const sailing = sailingsOnDay(systemTimetables.kff, 'kff-so', '2026-12-02').find((leg) => leg.from === 'SFF');
    updatePositions('kff', [{mmsi: '368206360', ...southworth, speed: 0, heading: 0, time: sailing.departure - 300,
      source: 'ais'}]);
    expect(boatRecord(buildSystemData(sailing.departure - 300), 'Commander'))
        .toMatchObject({OpRouteAbbrev: ['kff-so'], DepartingTerminalAbbrev: 'SFF'});
  });

  test('a boat tied up at the dock (no trip in Kitsap\'s feed) takes no sailing', () => {
    // 2 December 2026: Lady Swift in from Seattle at 18:07 and tied up at Bremerton, reporting no trip,
    // was given the 19:05 (run by Reliance, missing from the feed) and shown 42 minutes late.
    const kitsap = (time, speed, tripId) => ({vehicleId: 'LdySwft', ...BREMERTON, speed, heading: 0, time,
      routeHint: tripId ? 'kff-br' : null, tripId, source: 'feed', reportsTrips: true});
    const trip = sailingsOnDay(systemTimetables.kff, 'kff-br', '2026-12-02')
        .find((sailing) => sailing.from === 'BFF' && sailing.departure >= at('19:00')).tripId;
    updatePositions('kff', [kitsap(at('18:06'), 10, null)]);
    buildSystemData(at('18:06'));
    updatePositions('kff', [kitsap(at('18:08'), 0, null)]);
    buildSystemData(at('18:08'));
    updatePositions('kff', [kitsap(at('19:30'), 0, null)]);
    const tiedUp = boatRecord(buildSystemData(at('19:30')), 'Lady Swift');
    expect(tiedUp.ScheduledDeparture).toBeNull();
    expect(tiedUp.VesselWatchShutFlag).toBe('1');
    // Reporting the trip, she's on it (late).
    updatePositions('kff', [kitsap(at('19:31'), 0, trip)]);
    expect(boatRecord(buildSystemData(at('19:31')), 'Lady Swift').ScheduledDeparture).not.toBeNull();
  });

  test('foot ferries keep to the foot routes', () => {
    // Admiral Pete idle at Bremerton is on a foot route, never the fast ferry's.
    updatePositions('kff', [{vehicleId: 'AdmPete', ...BREMERTON, speed: 0, heading: 0, time: at('12:00'), source: 'feed'}]);
    expect(['kff-po', 'kff-an']).toContain(boatRecord(buildSystemData(at('12:00')), 'Admiral Pete').OpRouteAbbrev[0]);
  });
});

describe('San Francisco Bay Ferry', () => {
  beforeEach(() => resetSystemState());
  const PACIFIC = 'America/Los_Angeles';
  const OAKLAND = {lat: 37.79509, lon: -122.27976};
  const ALAMEDA = {lat: 37.79076, lon: -122.29398};

  test('a boat tied up near its dock overnight takes no sailing when it comes back to the dock', () => {
    // 3 December 2026: Carina docked at Seaplane Lagoon, then lay overnight at the layup berth 0.7 km off
    // (never toward San Francisco, so never "left"). Coming back to the dock at 06:13, she was taken to leave
    // on a sailing another boat had (two boats on Seaplane's 06:00 and 06:30).
    const day = '2026-12-03';
    const at = (hhmm) => gtfsInstant(day, hhmm.split(':').reduce((h, m) => (h * 3600) + (m * 60)), PACIFIC);
    const seaplane = {lat: systemTerminals.SPL.lat, lon: systemTerminals.SPL.lon};
    const layup = {lat: 37.770748, lon: -122.300145};
    const carina = (place, hhmm, speed = 0) => updatePositions('sfb', [{vehicleId: 'Carina', ...place, speed,
      heading: 0, time: at(hhmm), source: 'feed'}]);
    carina(seaplane, '00:30');
    buildSystemData(at('00:30'));
    for (const hhmm of ['00:40', '01:00', '03:00', '06:10']) {
      carina(layup, hhmm);
      buildSystemData(at(hhmm));
    }
    // Under way from the layup berth to the dock: on no sailing.
    carina({lat: 37.7716, lon: -122.3010}, '06:16', 8.7);
    expect(boatRecord(buildSystemData(at('06:16')), 'Carina').ScheduledDeparture).toBeNull();
    // At the dock, she takes the next sailing.
    carina(seaplane, '06:22');
    const docked = boatRecord(buildSystemData(at('06:22')), 'Carina');
    expect(docked).toMatchObject({AtDock: true, DepartingTerminalAbbrev: 'SPL'});
    expect(docked.ScheduledDeparture).not.toBeNull();
  });

  test('a boat docked at the next terminal in one report left the first on its sailing', () => {
    // 3 December 2026, Lyra's reports from 511: Mare Island's 05:15, 0.6 km to Vallejo. She went from docked
    // at Mare Island to docked at Vallejo, never seen leaving, so no Mare Island sailing was logged.
    const day = '2026-12-03';
    const at = (hms) => gtfsInstant(day, hms.split(':').reduce((t, part) => (t * 60) + Number(part), 0), PACIFIC);
    const tripId = '20261102_20270228_vjo_am1_vjo_1';
    const report = (hms, lat, lon, speed) => {
      updatePositions('sfb', [{vehicleId: 'Lyra', lat, lon, speed, heading: 0, time: at(hms), tripId,
        routeHint: ['sfb-vj', 'sfb-mi'], source: 'feed'}]);
      return boatRecord(buildSystemData(at(hms)), 'Lyra');
    };
    report('05:15:02', 38.1015015, -122.2693100, 0);
    report('05:16:31', 38.1015701, -122.2693710, 2.6);
    report('05:18:02', 38.1022606, -122.2686234, 3.5);
    report('05:19:32', 38.1008301, -122.2661133, 6.1);
    report('05:21:02', 38.0996895, -122.2634430, 4.3);
    // Stopped at Vallejo: under way from Mare Island for this pass, docked at Vallejo at the next.
    const hop = report('05:22:33', 38.0998802, -122.2628403, 0);
    expect(hop).toMatchObject({AtDock: false, DepartingTerminalAbbrev: 'MAR', OpRouteAbbrev: ['sfb-mi']});
    expect(getEpochSecondsFromWSDOT(hop.ScheduledDeparture)).toBe(at('05:15:00'));
    // Left when she began moving off the dock.
    expect(getEpochSecondsFromWSDOT(hop.LeftDock)).toBe(at('05:16:31'));
    expect(boatRecord(buildSystemData(at('05:22:43')), 'Lyra')).toMatchObject({AtDock: true, DepartingTerminalAbbrev: 'VJO'});
  });

  test('the water shuttle, Woodstock, runs the Short Hop, and the big boats never do', () => {
    // Woodstock at Jack London Square's shuttle dock as 511 reports it, before a Tuesday sailing from there.
    const sailing = sailingsOnDay(systemTimetables.sfb, 'sfb-sh', '2026-12-01').find((leg) => leg.from === 'JLS');
    const now = sailing.departure - 120;
    updatePositions('sfb', [
      {vehicleId: 'Woodstock', lat: 37.79404, lon: -122.27788, speed: 0, heading: 0, time: now, source: 'feed'},
      {vehicleId: 'Taurus', ...OAKLAND, speed: 0, heading: 0, time: now, source: 'feed'},
    ]);
    const data = buildSystemData(now);
    expect(boatRecord(data, 'Woodstock')).toMatchObject({OpRouteAbbrev: ['sfb-sh'], DepartingTerminalAbbrev: 'JLS'});
    expect(boatRecord(data, 'Taurus').OpRouteAbbrev).not.toEqual(['sfb-sh']);
  });

  test('a trip calling at three terminals runs one sailing per leg, and a boat is on the leg from its dock', () => {
    // A Saturday trip San Francisco > Alameda > Oakland: two legs with one trip ID.
    const day = '2026-12-05';
    const legsOn = (routeId) => sailingsOnDay(systemTimetables.sfb, routeId, day);
    const toAlameda = legsOn('sfb-ala').find((sailing) => sailing.from === 'FBG' &&
      legsOn('sfb-oa').some((leg) => leg.tripId === sailing.tripId));
    const onward = legsOn('sfb-oa').find((sailing) => sailing.tripId === toAlameda.tripId);
    expect(onward).toMatchObject({from: 'ALA', to: 'OAK', block: toAlameda.block});
    expect(onward.departure).toBeGreaterThanOrEqual(toAlameda.arrival);

    // Zalophus at Alameda on that trip: the Alameda > Oakland leg (not back to San Francisco).
    const now = onward.departure - 120;
    expect(localParts(now, PACIFIC).date).toBe(day);
    updatePositions('sfb', [{vehicleId: 'Zalophus', ...ALAMEDA, speed: 0, heading: 0, time: now,
      routeHint: ['sfb-oak', 'sfb-ala', 'sfb-oa'], tripId: toAlameda.tripId, source: 'feed'}]);
    const record = boatRecord(buildSystemData(now), 'Zalophus');
    expect(record).toMatchObject({OpRouteAbbrev: ['sfb-oa'], DepartingTerminalAbbrev: 'ALA', ArrivingTerminalAbbrev: 'OAK'});
    expect(getEpochSecondsFromWSDOT(record.ScheduledDeparture)).toBe(onward.departure);
  });

  test('a spare laid up at Oakland stays off the Short Hop', () => {
    updatePositions('sfb', [{vehicleId: 'Taurus', ...OAKLAND, speed: 0, heading: 0, time: at('12:00'), source: 'feed'}]);
    expect(boatRecord(buildSystemData(at('12:00')), 'Taurus').OpRouteAbbrev[0]).not.toBe('sfb-sh');
  });
});

describe('laid-up boats', () => {
  beforeEach(() => resetSystemState());

  test('a boat still at a maintenance berth, with no trip, is left out', () => {
    // Karl and Taurus at Alameda Point (2026-11-30), 700 m from the Seaplane terminal.
    const yard = {lat: 37.77082, lon: -122.30006};
    updatePositions('sfb', [{vehicleId: 'Karl', ...yard, speed: 0, heading: 0, time: at('09:00'), source: 'feed'}]);
    expect(boatRecord(buildSystemData(at('09:00')), 'Karl')).toBeUndefined();
    // Moving off the berth, it's back.
    updatePositions('sfb', [{vehicleId: 'Karl', ...yard, speed: 12, heading: 0, time: at('09:01'), source: 'feed'}]);
    expect(boatRecord(buildSystemData(at('09:01')), 'Karl')).toBeDefined();
  });
});

describe('Golden Gate Ferry', () => {
  beforeEach(() => resetSystemState());

  test('its triangle trips keep their San Francisco legs and drop the empty move between Marin docks', () => {
    // 511's Golden Gate feed runs to 12 December 2026.
    const day = '2026-12-05';
    const tiburon = sailingsOnDay(systemTimetables.ggf, 'ggf-ti', day);
    expect(tiburon.length).toBeGreaterThan(0);
    expect(systemTimetables.ggf.trips.every((trip) => trip[3] === 'GGB' || trip[5] === 'GGB')).toBe(true);
  });

  test('an AIS report puts a boat on its class\'s routes', () => {
    // Sonoma (a Spaulding boat) docked in San Francisco: on Sausalito, Tiburon or Angel Island, never Larkspur.
    const gate = {lat: 37.796227, lon: -122.393095};
    updatePositions('ggf', [{mmsi: 366969970, ...gate, speed: 0, heading: 0, time: at('12:00'), source: 'ais'}]);
    expect(['ggf-sa', 'ggf-ti', 'ggf-an']).toContain(boatRecord(buildSystemData(at('12:00')), 'Sonoma').OpRouteAbbrev[0]);
  });
});

describe('AIS with a feed trip', () => {
  beforeEach(() => resetSystemState());

  test('an AIS report keeps the trip the operator\'s feed gave the boat', () => {
    const day = '2026-12-05';
    const legsOn = (routeId) => sailingsOnDay(systemTimetables.sfb, routeId, day);
    const toAlameda = legsOn('sfb-ala').find((sailing) => sailing.from === 'FBG' &&
      legsOn('sfb-oa').some((leg) => leg.tripId === sailing.tripId));
    const onward = legsOn('sfb-oa').find((sailing) => sailing.tripId === toAlameda.tripId);
    const alameda = {lat: 37.79076, lon: -122.29398};
    const now = onward.departure - 120;
    // 511 gives Zalophus its trip; a newer AIS report (no trip) follows.
    updatePositions('sfb', [{vehicleId: 'Zalophus', ...alameda, speed: 0, heading: 0, time: now - 60,
      routeHint: ['sfb-oak', 'sfb-ala', 'sfb-oa'], tripId: toAlameda.tripId, source: 'feed'}]);
    updatePositions('sfb', [{mmsi: 368434280, ...alameda, speed: 0, heading: 0, time: now, source: 'ais'}]);
    expect(boatRecord(buildSystemData(now), 'Zalophus').OpRouteAbbrev).toEqual(['sfb-oa']);
  });
});

describe('schedule strings by block', () => {
  beforeEach(() => resetSystemState());

  test('a boat seen on a sailing names every sailing of its block that day; other blocks stay unnamed', () => {
    const day = '2026-12-05';
    const legsOn = (routeId) => sailingsOnDay(systemTimetables.sfb, routeId, day);
    const toAlameda = legsOn('sfb-ala').find((sailing) => sailing.from === 'FBG' &&
      legsOn('sfb-oa').some((leg) => leg.tripId === sailing.tripId));
    const now = toAlameda.departure - 120;
    updatePositions('sfb', [{vehicleId: 'Zalophus', lat: 37.79476, lon: -122.39125, speed: 0, heading: 0, time: now,
      routeHint: ['sfb-oak', 'sfb-ala', 'sfb-oa'], tripId: toAlameda.tripId, source: 'feed'}]);
    const {schedules} = buildSystemData(now);
    const zalophusSlot = 4;
    const times = (routeId) => schedules[routeId].TerminalCombos.flatMap((combo) => combo.Times);
    const blockOf = (routeId, time) => legsOn(routeId).find((sailing) =>
      sailing.departure === getEpochSecondsFromWSDOT(time.DepartingTime)).block;
    for (const routeId of ['sfb-oak', 'sfb-ala', 'sfb-oa']) {
      for (const time of times(routeId)) {
        expect(time.VesselPositionNum).toBe(blockOf(routeId, time) === toAlameda.block ? zalophusSlot : null);
      }
    }
    expect(times('sfb-oa').some((time) => time.VesselPositionNum === zalophusSlot)).toBe(true);
  });
});

describe('chained blocks', () => {
  test('a feed without blocks is chained first in, first out after the turnaround', async () => {
    const {chainBlocks} = await import('../src/systems/GtfsTimetableBuilder.js');
    // Two boats, 25-minute crossings, 5-minute turnarounds: A leaves STG at 0, B leaves WHT at 0.
    const rows = [
      ['sif', 'day', null, 'STG', 0, 'WHT', 1500, 'a1'],
      ['sif', 'day', null, 'WHT', 0, 'STG', 1500, 'b1'],
      ['sif', 'day', null, 'STG', 1800, 'WHT', 3300, 'b2'],
      ['sif', 'day', null, 'WHT', 1800, 'STG', 3300, 'a2'],
      // A third boat enters at 2000 (none ready at WHT until 3600).
      ['sif', 'day', null, 'WHT', 2000, 'STG', 3500, 'c1'],
    ];
    chainBlocks(rows, 300);
    const block = (tripId) => rows.find((row) => row[7] === tripId)[2];
    expect(block('a2')).toBe(block('a1'));
    expect(block('b2')).toBe(block('b1'));
    expect(new Set(rows.map((row) => row[2])).size).toBe(3);
  });

  test('Staten Island\'s weekday runs on five boats, its weekends on two', () => {
    const blocks = (day) => new Set(sailingsOnDay(systemTimetables.sif, 'sif', day).map((sailing) => sailing.block)).size;
    expect(blocks('2026-12-02')).toBe(5);
    expect(blocks('2026-12-05')).toBe(2);
  });
});
