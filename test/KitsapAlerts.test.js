import fs from 'fs';
import {kitsapAlertItems} from '../src/attention/AttentionItems.js';
import {isRouteOnlyAlert} from '../src/notifications/RouteAlertEvaluator.js';
import {kitsapAlertsByRoute, kitsapAlertState, kitsapRiderAlerts, uncoveredAlerts} from '../src/systems/KitsapFeed.js';
import {applySystemAlerts, resetSystemState, updateFeedAlerts} from '../src/systems/SystemVessels.js';

// Kitsap's rider alerts on January 1, 2027 (texts shortened).
const feed = JSON.parse(fs.readFileSync('test/fixtures/kitsap-rider-alerts-2027-01-01.json', 'utf8'));
const KINGSTON = '528396e8-61d8-4b47-822f-ff584dce1fd1';
const at = (text) => Date.parse(text) / 1000;
const NEW_YEARS_DAY = at('2027-01-01T11:00:00-08:00');
const THURSDAY = at('2027-01-07T12:00:00-08:00');
const alerts = kitsapRiderAlerts(feed);
const ids = (list) => list.map((alert) => alert.id);

describe('Kitsap rider alerts', () => {
  beforeEach(() => {
    resetSystemState();
    Object.assign(kitsapAlertState, {alerts: [], readAt: null});
  });

  test('only ferry ones, in English, with their routes', () => {
    expect(alerts).toHaveLength(4);
    const kingston = alerts.find((alert) => alert.id === KINGSTON);
    expect(kingston.title).toBe('Kingston Fast Ferry will temporarily use WSF dock in Kingston starting Jan. 5');
    expect([...kingston.routeIds].sort()).toEqual(['401', '404']);
    expect(kingston.agencyWide).toBe(false);
  });

  test('a holiday notice that mentions ferries is every ferry route\'s; one that doesn\'t is left out', () => {
    const holiday = alerts.find((alert) => alert.agencyWide);
    expect(holiday.routeIds).toHaveLength(8);
    const buses = {...feed.find((alert) => alert.uuid === holiday.id), header_text: [{text: 'No buses', language: 'en'}],
      description_text: []};
    expect(kitsapRiderAlerts([buses])).toEqual([]);
  });

  test('those a service change covers aren\'t shown twice', () => {
    expect(uncoveredAlerts(alerts).every((alert) => alert.agencyWide)).toBe(true);
    expect(ids(uncoveredAlerts(alerts, []))).toEqual(ids(alerts));
  });

  test('a new one reaches its route once, only while it\'s in effect, and can be pushed', () => {
    const fresh = {...alerts.find((alert) => alert.id === KINGSTON), id: 'new'};
    Object.assign(kitsapAlertState, {alerts: [fresh]});
    expect(kitsapAlertsByRoute(NEW_YEARS_DAY)).toEqual({});
    updateFeedAlerts('kf', kitsapAlertsByRoute(THURSDAY));
    const data = {'kf-ki': {}, 'kf-br': {}};
    applySystemAlerts(data, THURSDAY);
    const shown = data['kf-ki'].RouteAlerts.filter((alert) => alert.Source === 'ServiceAlert');
    expect(shown).toHaveLength(1);
    expect(isRouteOnlyAlert(shown[0])).toBe(true);
    expect(data['kf-br'].RouteAlerts).toEqual([]);
  });

  test('anything but a list is refused', () => {
    expect(() => kitsapRiderAlerts({error: 'moved'})).toThrow();
  });

  test('the owner is told of a new one, ahead of time too, and when they can\'t be read', () => {
    const state = {alerts, readAt: NEW_YEARS_DAY};
    expect(kitsapAlertItems(NEW_YEARS_DAY, 0, state)).toEqual([]);
    const items = kitsapAlertItems(NEW_YEARS_DAY, 0, state, []);
    expect(items.map((item) => item.key)).toContain(`kitsap-alert:${KINGSTON}`);
    expect(items).toHaveLength(3);
    expect(kitsapAlertItems(at('2027-03-01T12:00:00-08:00'), 0, {...state, readAt: at('2027-03-01T11:00:00-08:00')}, []))
        .toEqual([]);
    expect(kitsapAlertItems(NEW_YEARS_DAY + (25 * 3600), 0, state).map((item) => item.key)).toEqual(['kitsap-alerts:unread']);
  });
});
