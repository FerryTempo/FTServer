import {boatsAreMissing, fareItems, getAttentionItems, taskItems, timetableItems} from '../src/attention/AttentionItems.js';
import {gtfsInstant, supersede} from '../src/systems/SystemTimetable.js';
import {resetSystemState, systemTimetables, updatePositions} from '../src/systems/SystemVessels.js';

const KITSAP_ROUTES = ['kff-br', 'kff-ki', 'kff-so', 'kff-po', 'kff-an'];
const timetable = (start, end, routes = KITSAP_ROUTES) => ({
  system: 'kff', timeZone: 'America/Los_Angeles', feedVersion: start, validFrom: start, validThru: end,
  services: {daily: {days: [1, 1, 1, 1, 1, 1, 1], start, end, add: [], remove: []}},
  trips: routes.map((route) => [route, 'daily', null, 'A', 36000, 'B', 36600, null]),
});
const pacific = (date, hour) => gtfsInstant(date, hour * 3600, 'America/Los_Angeles');

describe('Attention items', () => {
  const current = timetable('2026-09-13', '2026-12-05');

  test('a timetable ending soon is listed until one follows without a gap', () => {
    expect(timetableItems('kff', current, '2026-11-20')).toEqual([]);
    expect(timetableItems('kff', current, '2026-11-30')).toEqual([{
      key: 'timetable:kff:2026-12-05',
      text: 'Kitsap Fast Ferries: timetable ends December 5, 2026; no newer one is loaded',
      soon: false,
      overdue: false,
    }]);
    expect(timetableItems('kff', current, '2026-12-02')[0].soon).toBe(true);
    const followed = supersede(current, timetable('2026-12-06', '2027-03-13'), '2026-11-30');
    expect(timetableItems('kff', followed, '2026-11-30')).toEqual([]);
    const gap = supersede(current, timetable('2026-12-10', '2027-03-13'), '2026-11-30');
    expect(timetableItems('kff', gap, '2026-11-30')[0].text).toContain('the next one starts December 10, 2026');
    expect(timetableItems('kff', gap, '2026-12-07')[0]).toEqual({key: 'timetable:kff:ended',
      text: 'Kitsap Fast Ferries: no timetable for today; the next one starts December 10, 2026'});
    expect(timetableItems('kff', current, '2026-12-06')[0].text).toContain('no newer one is loaded');
  });

  test('missing routes, rejected updates and repeated failures are listed', () => {
    const without = supersede(current, timetable('2026-12-06', '2027-03-13', KITSAP_ROUTES.slice(0, 4)), '2026-11-30');
    const [item] = timetableItems('kff', without, '2026-11-30');
    expect(item.key).toBe('routes:kff:kff-an');
    expect(item.text).toMatch(/from December 6, 2026$/);
    expect(timetableItems('kff', without, '2026-12-07')[0].text).toMatch(/in its timetable$/);

    const keys = (problem) => timetableItems('kff', current, '2026-10-01', problem).map(({key}) => key);
    expect(keys({refused: 'no trips'})).toEqual(['refused:kff']);
    expect(keys({failures: 1})).toEqual([]);
    expect(keys({failures: 2})).toEqual(['failed:kff']);
  });

  test('fares that change in the feed are hidden and listed, and old ones are due a check', async () => {
    const {faresFor} = await import('../src/systems/SystemFares.js');
    const feed = (westbound) => ({...current, fares: {'400': [2], '403': [westbound]}});
    expect(fareItems('kff', feed(13), '2026-12-01')).toEqual([]);
    expect(faresFor('kff-br', feed(13)).Groups.map((group) => group.Title)).toEqual(['To Seattle', 'From Seattle']);

    expect(fareItems('kff', feed(14), '2026-12-01')).toEqual([{
      key: 'fares:kff:kff-br',
      text: 'Kitsap Fast Ferries: its feed\'s fares differ from those listed for Bremerton / Seattle',
    }]);
    expect(faresFor('kff-br', feed(14))).toBeNull();
    expect(faresFor('kff-ki', feed(14))).not.toBeNull();
    // A free ferry that starts charging is listed too.
    expect(fareItems('sfb', {...current, fares: {OAS: [2]}}, '2026-12-01').map((item) => item.key)).toEqual(['fares:sfb:sfb-sh']);
    // A feed without fares can't be checked.
    expect(fareItems('kff', current, '2026-12-01')).toEqual([]);

    const fares = {'kff-br': {checked: '2026-12-01'}, 'kff-ki': {checked: '2027-01-01'}};
    expect(fareItems('kff', current, '2027-05-31', fares)).toEqual([]);
    expect(fareItems('kff', current, '2027-06-01', fares)[0].text)
        .toBe('Kitsap Fast Ferries: check its fares again (last checked December 1, 2026)');
  });

  test('boats are missing only after an hour of sailings without a report', () => {
    const hour = 3600;
    const now = 100 * hour;
    const departures = [now - (1.5 * hour), now - (0.5 * hour)];
    expect(boatsAreMissing(departures, 0, now, 0)).toBe(true);
    expect(boatsAreMissing(departures, now - hour, now, 0)).toBe(false);
    // The server has just started.
    expect(boatsAreMissing(departures, 0, now, now - hour)).toBe(false);
    // The first sailing after a break, and after the last of the day.
    expect(boatsAreMissing([now - (7 * hour), now - 60], now - (8 * hour), now, 0)).toBe(false);
    expect(boatsAreMissing([now - (1.5 * hour)], 0, now, 0)).toBe(false);
  });

  test('a system whose boats stop reporting is listed, and clears when one does', () => {
    resetSystemState();
    const now = gtfsInstant('2026-12-02', 12 * 3600, 'America/New_York');
    const listed = () => getAttentionItems(now, 0).some(({key}) => key === 'boats:sif');
    expect(listed()).toBe(true);
    updatePositions('sif', [{mmsi: 368143050, lat: 40.644169, lon: -74.072201, speed: 0, heading: 0, time: now - 60}]);
    expect(listed()).toBe(false);
    resetSystemState();
  });

  test('every bundled timetable has all its routes, and no item shows the 511 key', () => {
    const saved = process.env.SF511_API_KEY;
    const now = pacific('2026-12-01', 12);
    delete process.env.SF511_API_KEY;
    const without = getAttentionItems(now, now);
    process.env.SF511_API_KEY = 'not-a-real-key';
    const withKey = getAttentionItems(now, now);
    if (saved === undefined) delete process.env.SF511_API_KEY;
    else process.env.SF511_API_KEY = saved;
    expect(Object.keys(systemTimetables)).toHaveLength(5);
    expect(without.filter(({key}) => key.startsWith('routes:'))).toEqual([]);
    expect(without.some(({key}) => key === 'key:sf511')).toBe(true);
    expect(withKey.some(({key}) => key === 'key:sf511')).toBe(false);
    expect(JSON.stringify(withKey)).not.toContain('not-a-real-key');
  });

  test('tasks show their date, and when it\'s near or past', () => {
    const task = (due) => taskItems([{id: 'a', text: 'Do it', due}], '2026-12-10')[0];
    expect(task(null)).toEqual({key: 'task:a', text: 'Do it'});
    expect(task('2026-12-20')).toEqual({key: 'task:a', text: 'Do it (due December 20, 2026)', soon: false, overdue: false});
    expect(task('2026-12-13')).toMatchObject({soon: true, overdue: false});
    expect(task('2026-12-09')).toMatchObject({soon: true, overdue: true});
  });
});
