import {changeItems} from '../src/attention/AttentionItems.js';
import {changesOn, checkSources, visibleText, watchState, withChanges} from '../src/systems/ServiceChanges.js';

const CANCELLED = {id: 'out', routes: ['kff-an'], from: '2026-11-02', until: null, cancelled: true, title: 'Out',
  source: {name: 'Kitsap Transit', url: 'https://example.org/page'}, watch: 'sailings are canceled', recheck: '2026-12-07'};
const TEMPORARY = {id: 'temp', routes: ['kff-po'], from: '2026-11-02', until: '2026-12-31', feedVersion: 'v1', first: 'POR',
  weekdays: [['5:00', '5:07', '5:10', '5:17'], ['20:30', '20:42', '21:00', '21:12']], title: 'Temporary',
  source: CANCELLED.source, watch: 'Temporary schedule', recheck: '2026-12-07'};
const usual = [{from: 'POR', to: 'BFF', departure: 1, arrival: 2, block: 'a', tripId: 't'},
  {from: 'BFF', to: 'POR', departure: 3, arrival: 4, block: 'a', tripId: 'u'}];
// Tuesday, December 1.
const apply = (routeId, day = '2026-12-01', {version = 'v1', sailings = usual} = {}) =>
  withChanges(routeId, day, sailings, version, (seconds) => seconds, [CANCELLED, TEMPORARY]);

describe('Service changes', () => {
  test('apply to their routes and dates only', () => {
    const ids = (routeId, day) => changesOn(routeId, day, [CANCELLED, TEMPORARY]).map((change) => change.id);
    expect(ids('kff-an', '2026-11-01')).toEqual([]);
    expect(ids('kff-an', '2026-11-02')).toEqual(['out']);
    expect(ids('kff-an', '2027-11-02')).toEqual(['out']);
    expect(ids('kff-po', '2026-12-31')).toEqual(['temp']);
    expect(ids('kff-po', '2027-01-01')).toEqual([]);
    expect(ids('kff-br', '2026-12-01')).toEqual([]);
  });

  test('cancelled service keeps its sailings, as cancelled', () => {
    expect(apply('kff-an')).toEqual({running: [], cancelled: usual});
    expect(apply('kff-an', '2026-11-01')).toEqual({running: usual, cancelled: []});
  });

  test('a temporary timetable replaces the usual one, as one boat', () => {
    const {running, cancelled} = apply('kff-po');
    expect(cancelled).toEqual([]);
    expect(running.map(({from, to, departure}) => [from, to, departure / 60])).toEqual([
      ['POR', 'BFF', 300], ['BFF', 'POR', 310], ['POR', 'BFF', 1230], ['BFF', 'POR', 1260],
    ]);
    expect(new Set(running.map((sailing) => sailing.block))).toEqual(new Set(['temp']));
  });

  test('but not on weekends, on days without service, or over a newer timetable', () => {
    expect(apply('kff-po', '2026-12-05').running).toEqual(usual);
    expect(apply('kff-po', '2026-12-01', {sailings: []}).running).toEqual([]);
    expect(apply('kff-po', '2026-12-01', {version: 'v2'}).running).toEqual(usual);
  });
});

describe('Service change pages', () => {
  const logger = {error: () => {}};
  const page = (text, ok = true) => async () => ({ok, status: ok ? 200 : 503, statusText: '', text: async () => text});

  beforeEach(() => {
    for (const id of Object.keys(watchState)) delete watchState[id];
  });

  test('only visible text counts: pages keep old notices in comments', () => {
    expect(visibleText('<p>All <b>ferry</b>&nbsp;sailings<!-- are canceled --></p><script>are canceled</script>').trim())
        .toBe('All ferry sailings');
  });

  test('a notice that goes is noticed, and one that comes back', async () => {
    await checkSources(logger, [CANCELLED], page('<p>All sailings <b>are canceled</b> today</p>'));
    expect(watchState.out).toEqual({missing: 0, failed: 0});
    await checkSources(logger, [CANCELLED], page('<!-- sailings are canceled --> Running'));
    await checkSources(logger, [CANCELLED], page('Running'));
    expect(watchState.out.missing).toBe(2);
    // A page that can't be read says nothing either way.
    await checkSources(logger, [CANCELLED], page('', false));
    expect(watchState.out).toEqual({missing: 2, failed: 1});
    await checkSources(logger, [CANCELLED], page('sailings are canceled'));
    expect(watchState.out).toEqual({missing: 0, failed: 0});
  });

  test('changes on one page read it once', async () => {
    let reads = 0;
    const counted = () => {
      reads++;
      return page('sailings are canceled. Temporary schedule')();
    };
    await checkSources(logger, [CANCELLED, TEMPORARY], counted);
    expect(reads).toBe(1);
    expect(watchState.temp.missing).toBe(0);
  });
});

describe('Service changes needing attention', () => {
  const timetables = {kff: {feedVersion: 'v1'}};
  const item = (change, {today = '2026-12-01', watched = {}, tables = timetables} = {}) =>
    changeItems(today, [change], tables, watched)[0];

  test('each is listed until it\'s removed, with when to read its page again', () => {
    expect(item(CANCELLED)).toEqual({key: 'change:out', soon: false, overdue: false,
      text: 'Kitsap Fast Ferries: "Out": read its page again by December 7, 2026'});
    expect(item(CANCELLED, {today: '2026-12-05'})).toMatchObject({soon: true, overdue: false});
    expect(item(CANCELLED, {today: '2026-12-08'})).toMatchObject({soon: true, overdue: true});
  });

  test('a page that changes, or can\'t be read for a day, needs a look now', () => {
    expect(item(CANCELLED, {watched: {out: {missing: 1, failed: 0}}}).soon).toBe(false);
    expect(item(CANCELLED, {watched: {out: {missing: 2, failed: 0}}})).toMatchObject({soon: true,
      text: 'Kitsap Fast Ferries: "Out": its page no longer says so: is it over?'});
    expect(item(CANCELLED, {watched: {out: {missing: 0, failed: 23}}}).soon).toBe(false);
    expect(item(CANCELLED, {watched: {out: {missing: 0, failed: 24}}}).text).toContain('can\'t be read');
  });

  test('so does one that has ended, or a temporary timetable that a newer one replaced', () => {
    expect(item(TEMPORARY, {today: '2027-01-01'}).text).toContain('it has ended');
    expect(item(TEMPORARY, {tables: {kff: {feedVersion: 'v2'}}}).text).toContain('newer timetable');
  });
});
