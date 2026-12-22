import {systemRoutes, systemTerminals} from '../data/systems/SystemRoutes.js';
import {
  auditItems, exportAudit, getAudit, importAudit, judgeDay, observeSystem, resetAudit, SETTLE_SECONDS,
} from '../src/systems/SailingAudit.js';
import {gtfsInstant} from '../src/systems/SystemTimetable.js';
import {buildSystemData, getSystemDebug, resetSystemState, updatePositions} from '../src/systems/SystemVessels.js';

const DAY = '2026-12-02';
const seattle = (hhmm) => {
  const [hours, minutes] = hhmm.split(':').map(Number);
  return gtfsInstant(DAY, (hours * 3600) + (minutes * 60), 'America/Los_Angeles');
};
// Mid-crossing: half way between the terminals (the path's middle entry is at Pier 50).
const [wsMiddleLat, wsMiddleLon] = [(systemTerminals.SCR.lat + systemTerminals.P50.lat) / 2,
  (systemTerminals.SCR.lon + systemTerminals.P50.lon) / 2];
const today = {
  'kcwt-ws': [{from: 'SCR', departure: seattle('16:25')}, {from: 'P50', departure: seattle('16:45')},
    {from: 'SCR', departure: seattle('17:05')}],
  'kcwt-vi': [],
};
const boat = (name) => ({name, vesselId: name.length});
const fresh = (time) => [{time, lat: 47.6, lon: -122.34}];
// One pass a minute from `from` to `to`, with what each pass sees.
function watch(from, to, seen = () => ({})) {
  for (let now = seattle(from); now <= seattle(to); now += 60) {
    observeSystem('kcwt', now, {sailingDay: DAY, today, shown: [], hidden: [], positions: fresh(now), alerted: [],
      ...seen(now)});
  }
}

describe('Sailing audit', () => {
  beforeEach(resetAudit);

  test('a sailing a boat left on is fine; ones without a boat are listed, and judged only once they settle', () => {
    watch('16:00', '17:55', (now) => now >= seattle('16:26') && now < seattle('16:40') ? {shown: [
      {boat: boat('Spirit of Kingston'), routeId: 'kcwt-ws',
        position: {speed: 30, time: now, lat: wsMiddleLat, lon: wsMiddleLon},
        state: {docked: false, terminal: 'SCR', sailing: seattle('16:25'), leftAt: seattle('16:26')}},
    ]} : {});
    const result = judgeDay('kcwt', DAY, seattle('17:55'));
    expect(result['kcwt-ws']).toMatchObject({judged: 3, left: 1, unwatched: 0});
    expect(result['kcwt-ws'].missing.map(({reason}) => reason)).toEqual(['no boat seen', 'no boat seen']);
    expect(auditItems('kcwt', 'King County Water Taxi', DAY, seattle('17:55')).map((item) => item.key))
        .toEqual(['audit:kcwt-ws:unseen']);
    // Before 17:50 the 17:05 isn't judged yet, and one unseen sailing isn't an item.
    expect(judgeDay('kcwt', DAY, seattle('17:40'))['kcwt-ws'].judged).toBe(2);
    expect(auditItems('kcwt', 'King County Water Taxi', DAY, seattle('17:40'))).toEqual([]);
  });

  test('a hidden boat moving on the route explains a sailing without a boat, and is an item', () => {
    watch('16:00', '17:20', (now) => now >= seattle('16:27') && now < seattle('16:40') ? {hidden: [
      {boat: boat('Spirit of Kingston'), reason: 'listed out of service by its operator',
        position: {speed: 32, time: now, lat: wsMiddleLat, lon: wsMiddleLon}},
    ]} : {});
    const {missing, moves} = judgeDay('kcwt', DAY, seattle('17:20'))['kcwt-ws'];
    expect(moves).toEqual([{routeId: 'kcwt-ws', name: 'Spirit of Kingston', reason: 'listed out of service by its operator',
      from: seattle('16:27'), to: seattle('16:39')}]);
    expect(missing[0].reason).toBe('Spirit of Kingston moved on the route (listed out of service by its operator)');
    const [item] = auditItems('kcwt', 'King County Water Taxi', DAY, seattle('17:20'));
    expect(item.text).toContain('16:25');
    expect(getAudit(seattle('17:20')).kcwt[DAY]['kcwt-ws'].moves).toEqual([
      'Spirit of Kingston 16:27-16:39: listed out of service by its operator']);
  });

  test('sailings while nothing was watched (the server down, or no boat reporting) aren\'t judged', () => {
    // Down from 16:10 to 16:50: the 16:25 and 16:45 aren't judged; the 17:05 (watched from 16:55) is.
    watch('16:00', '16:10');
    watch('16:50', '17:55');
    expect(judgeDay('kcwt', DAY, seattle('17:55'))['kcwt-ws']).toMatchObject({judged: 3, unwatched: 2, left: 0});
    expect(judgeDay('kcwt', DAY, seattle('17:55'))['kcwt-ws'].missing.map(({departure}) => departure))
        .toEqual([seattle('17:05')]);
    expect(auditItems('kcwt', 'King County Water Taxi', DAY, seattle('17:55'))).toEqual([]);
    // Passes running but no boat reporting are a gap too.
    resetAudit();
    watch('16:00', '17:55', (now) => ({positions: now < seattle('16:20') ? fresh(now) : fresh(seattle('16:19'))}));
    expect(judgeDay('kcwt', DAY, seattle('17:55'))['kcwt-ws'].unwatched).toBe(3);
  });

  test('two boats given one sailing are an item; an alert explains a missing boat', () => {
    const docked = (name) => ({boat: boat(name), routeId: 'kcwt-ws', position: {speed: 0, time: seattle('16:20')},
      state: {docked: true, terminal: 'SCR', claim: seattle('16:25')}});
    watch('16:00', '17:35', (now) => ({alerted: ['kcwt-ws'],
      shown: now === seattle('16:20') ? [docked('Doc Maynard'), docked('Sally Fox')] : []}));
    const result = judgeDay('kcwt', DAY, seattle('17:35'))['kcwt-ws'];
    expect(result.doubles).toEqual([{from: 'SCR', departure: seattle('16:25'), names: ['Doc Maynard', 'Sally Fox']}]);
    expect(result.missing.map(({reason}) => reason)).toEqual(['an alert was in effect', 'an alert was in effect']);
    expect(auditItems('kcwt', 'King County Water Taxi', DAY, seattle('17:35')).map((item) => item.key))
        .toEqual(['audit:kcwt-ws:doubles']);
  });

  test('through the vessel pass: a West Seattle sailing made by a boat listed out of service', () => {
    resetSystemState();
    const SPIRIT_OF_KINGSTON = 338754000;
    const DOC_MAYNARD = 338224000;
    const scr = {lat: systemTerminals.SCR.lat, lon: systemTerminals.SCR.lon};
    const pier50 = {lat: systemTerminals.P50.lat, lon: systemTerminals.P50.lon};
    const report = (mmsi, place, hhmm, speed = 0, inService = false) =>
      updatePositions('kcwt', [{mmsi, ...place, time: seattle(hhmm), speed, heading: 60, inService, source: 'feed'}]);
    for (let minute = 0; minute <= 80; minute++) {
      const hhmm = `${16 + Math.floor((10 + minute) / 60)}:${String((10 + minute) % 60).padStart(2, '0')}`;
      // Doc Maynard, in service, keeps a boat reporting; Spirit of Kingston runs the 16:25 and the 16:45.
      report(DOC_MAYNARD, {lat: 47.5113, lon: -122.4648}, hhmm, 0, true);
      const place = minute < 17 ? scr : minute < 30 ? {lat: wsMiddleLat, lon: wsMiddleLon} : minute < 36 ? pier50 :
        minute < 48 ? {lat: wsMiddleLat, lon: wsMiddleLon} : scr;
      const moving = place.lat === wsMiddleLat;
      report(SPIRIT_OF_KINGSTON, place, hhmm, moving ? 30 : 0);
      buildSystemData(seattle(hhmm));
    }
    const result = judgeDay('kcwt', DAY, seattle('17:30'))['kcwt-ws'];
    expect(result.left).toBeGreaterThanOrEqual(2);
    expect(result.missing.filter(({departure}) => departure <= seattle('16:45'))).toEqual([]);
    resetSystemState();
  });

  test('a feed boat the fleet doesn\'t know is listed, and moving on a route explains its sailings', () => {
    resetSystemState();
    // Kitsap's Southworth boat under a feed ID no fleet boat matches, crossing mid-route; a bus and an AIS
    // report the fleet doesn't know are left out.
    const [lat, lon] = systemRoutes['kf-so'].path[4];
    for (let minute = 0; minute <= 90; minute++) {
      const now = seattle('06:00') + (minute * 60);
      updatePositions('kf', [
        {vehicleId: 'XNewBoat', lat, lon, speed: 30, heading: 60, time: now, source: 'feed'},
        {vehicleId: '3501', lat, lon, speed: 30, heading: 60, time: now, source: 'feed'},
        {vehicleId: '7001', lat, lon, speed: 30, heading: 60, time: now, routeHint: 'kf-so', source: 'feed'},
        {vehicleId: 'Relnce', lat: 47.5619, lon: -122.6231, speed: 0, heading: 0, time: now, source: 'feed'},
      ]);
      updatePositions('kf', [{mmsi: '123456789', lat, lon, speed: 30, heading: 60, time: now, source: 'ais'}]);
      buildSystemData(now);
    }
    expect(getSystemDebug(seattle('07:30')).kf.unmatchedFeedBoats.map((position) => position.vehicleId).sort())
        .toEqual(['7001', 'XNewBoat']);
    const result = judgeDay('kf', DAY, seattle('07:30'))['kf-so'];
    expect(result.moves.find((move) => move.name === 'XNewBoat').reason).toBe('"XNewBoat" in the feed, not in the fleet');
    expect(result.missing.length).toBeGreaterThan(0);
    expect(result.missing.every(({reason}) => /^(XNewBoat|7001) moved on the route/.test(reason))).toBe(true);
    resetSystemState();
  });

  test('a route where no watched sailing had a boat is an item, even under an alert', () => {
    watch('16:00', '17:55', () => ({alerted: ['kcwt-ws']}));
    expect(auditItems('kcwt', 'King County Water Taxi', DAY, seattle('17:55')).map((item) => item.key))
        .toEqual(['audit:kcwt-ws:none']);
  });

  test('restored state drops routes and systems the server no longer has (Kitsap kff-* became kf-*)', () => {
    watch('16:00', '17:55');
    const saved = exportAudit();
    const oldDay = {sailings: {'kff-an': [['BFF', seattle('16:25')]]}, left: {}, moves: [], alerted: {'kff-an': true},
      doubles: {[`kff-an|BFF|${seattle('16:25')}`]: ['A', 'B']}};
    saved.kff = {watchedAt: seattle('17:55'), gaps: [], days: {[DAY]: oldDay}};
    saved.kcwt.days[DAY].sailings['kcwt-gone'] = [['SCR', seattle('16:25')]];
    importAudit(JSON.parse(JSON.stringify(saved)));
    expect(() => getAudit(seattle('17:55'))).not.toThrow();
    const audit = getAudit(seattle('17:55'));
    expect(Object.keys(audit)).toEqual(['kcwt']);
    expect(Object.keys(audit.kcwt[DAY]).sort()).toEqual(['kcwt-vi', 'kcwt-ws']);
    expect(audit.kcwt[DAY]['kcwt-ws'].missing).toHaveLength(3);
  });

  test('sailings settle 45 minutes after their time', () => {
    expect(SETTLE_SECONDS).toBe(45 * 60);
  });
});
