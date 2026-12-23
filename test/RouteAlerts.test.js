import express from 'express';
import NotificationStore from '../src/notifications/NotificationStore.js';
import RouteAlertStore from '../src/notifications/RouteAlertStore.js';
import RouteAlertEvaluator, { isRouteOnlyAlert } from '../src/notifications/RouteAlertEvaluator.js';
import { createNotificationRouter } from '../src/notifications/NotificationRoutes.js';
import { DEFAULT_NOTIFICATION_LIMITS } from '../src/notifications/NotificationLimits.js';

const NOW = 1798000000;
const HOUR = 60 * 60;
const alert = (title, ids, extra = {}) => ({
  Title: title, Text: `${title} details`, AffectedRouteIDs: ids, RouteAlertFlag: true, ...extra,
});
const route = (alerts, extra = {}) => ({
  portData: { portWN: { TerminalName: 'Bremerton' }, portES: { TerminalName: 'Seattle' } }, RouteAlerts: alerts, ...extra,
});

let tokens;
let store;
let sent;
let respond;
let evaluator;

beforeEach(() => {
  tokens = new NotificationStore(':memory:');
  store = new RouteAlertStore(tokens.db);
  sent = [];
  respond = () => ({ sent: true });
  evaluator = new RouteAlertEvaluator(store, {
    sendNotification: async (token, payload, options) => {
      sent.push({ token, payload, options });
      return respond();
    },
  }, null, (deviceId) => tokens.markTokenDisabled(deviceId));
  for (const deviceId of ['d1', 'd2']) {
    tokens.upsertPushToken({ deviceId, platform: 'ios', token: `token-${deviceId}`, environment: 'production' });
  }
});

afterEach(() => tokens.close());

describe('route-only alerts', () => {
  test('name one route, or only the triangle\'s', () => {
    expect(isRouteOnlyAlert(alert('a', [3]))).toBe(true);
    expect(isRouteOnlyAlert(alert('a', ['kf-br']))).toBe(true);
    expect(isRouteOnlyAlert(alert('a', [13, 14, 15, 29]))).toBe(true);
    expect(isRouteOnlyAlert(alert('a', [3, 5]))).toBe(false);
    expect(isRouteOnlyAlert(alert('a', [1, 13, 14, 15]))).toBe(false);
    expect(isRouteOnlyAlert(alert('a', []))).toBe(false);
    expect(isRouteOnlyAlert({ Title: 'bulletin' })).toBe(false);
    expect(isRouteOnlyAlert(alert('a', [3], { RouteAlertFlag: false }))).toBe(false);
  });
});

describe('pushes', () => {
  test('a new alert goes once to its route\'s devices; ones already showing do not', async () => {
    const old = alert('Old', [3]);
    await evaluator.process({ 'sea-br': route([old]) }, NOW);
    store.setRoutes('d1', ['sea-br']);
    store.setRoutes('d2', ['ed-king']);
    await evaluator.process({ 'sea-br': route([old]) }, NOW + 5);
    expect(sent).toEqual([]);

    const data = { 'sea-br': route([old, alert('Kaleetan out', [3]), alert('All routes', [1, 3, 5])]) };
    await evaluator.process(data, NOW + 10);
    await evaluator.process(data, NOW + 15);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      token: 'token-d1',
      payload: { title: 'Bremerton / Seattle', body: 'Kaleetan out\nKaleetan out details', routeId: 'sea-br' },
      options: { platform: 'ios', environment: 'production' },
    });
  });

  test('an alert on several of a device\'s routes is sent once', async () => {
    store.setRoutes('d1', ['f-v', 's-v', 'f-s']);
    const leg = route([alert('Dock work', [13, 14, 15, 29])], { routeGroupName: 'Fauntleroy / Vashon / Southworth' });
    await evaluator.process({ 'f-v': leg, 's-v': leg, 'f-s': leg }, NOW);
    expect(sent.map(({ payload }) => payload.title)).toEqual(['Fauntleroy / Vashon / Southworth']);
  });

  test('an edited alert is sent again, replacing the earlier one', async () => {
    store.setRoutes('d1', ['sea-br']);
    await evaluator.process({ 'sea-br': route([alert('A', [3])]) }, NOW);
    await evaluator.process({ 'sea-br': route([alert('A', [3], { Text: 'Updated' })]) }, NOW + 5);
    expect(sent).toHaveLength(2);
    expect(sent[1].payload.collapseId).toBe(sent[0].payload.collapseId);
  });

  test('a short gap in the feed repeats nothing; the same words a day later are new', async () => {
    store.setRoutes('d1', ['sea-br']);
    const data = { 'sea-br': route([alert('A', [3])]) };
    await evaluator.process(data, NOW);
    store.prune(DEFAULT_NOTIFICATION_LIMITS, NOW + (12 * HOUR));
    await evaluator.process(data, NOW + (12 * HOUR));
    expect(sent).toHaveLength(1);
    store.prune(DEFAULT_NOTIFICATION_LIMITS, NOW + (37 * HOUR));
    await evaluator.process(data, NOW + (37 * HOUR));
    expect(sent).toHaveLength(2);
  });

  test('a failed send is retried each minute, and dropped after an hour', async () => {
    store.setRoutes('d1', ['sea-br']);
    respond = () => {
      throw new Error('down');
    };
    const data = { 'sea-br': route([alert('A', [3])]) };
    await evaluator.process(data, NOW);
    await evaluator.process(data, NOW + 5);
    expect(sent).toHaveLength(1);
    await evaluator.process(data, NOW + 60);
    expect(sent).toHaveLength(2);
    await evaluator.process(data, NOW + HOUR + 1);
    respond = () => ({ sent: true });
    await evaluator.process(data, NOW + HOUR + 120);
    expect(sent).toHaveLength(2);
  });

  test('a dead token is disabled, and an opted-out device gets nothing', async () => {
    store.setRoutes('d1', ['sea-br']);
    store.setRoutes('d2', ['sea-br']);
    store.setRoutes('d2', []);
    respond = () => ({ sent: false, invalidToken: true, reason: 'Unregistered' });
    await evaluator.process({ 'sea-br': route([alert('A', [3])]) }, NOW);
    await evaluator.process({ 'sea-br': route([alert('B', [3])]) }, NOW + 5);
    expect(sent.map(({ token }) => token)).toEqual(['token-d1']);
  });

  test('long text is cut to fit a push', async () => {
    store.setRoutes('d1', ['sea-br']);
    await evaluator.process({ 'sea-br': route([alert('A', [3], { Text: '🚢'.repeat(5000) })]) }, NOW);
    expect([...sent[0].payload.body]).toHaveLength(300);
  });
});

describe('PUT /route-alerts', () => {
  let server;

  async function put(body, limits = {}) {
    const app = express();
    app.use(express.json());
    app.use('/n', createNotificationRouter(tokens, null, () => null,
        { ...DEFAULT_NOTIFICATION_LIMITS, ...limits }, null, store));
    await new Promise((resolve) => {
      server = app.listen(0, resolve);
    });
    const response = await fetch(`http://127.0.0.1:${server.address().port}/n/route-alerts`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    await new Promise((resolve) => server.close(resolve));
    return response;
  }

  test('replaces the list, skips unknown routes, and an empty list turns alerts off', async () => {
    const response = await put({ deviceId: 'd1', routeIds: ['sea-br', 'f-v', 'sea-br', 'nope', 7, 'toString'] });
    expect(response.status).toBe(200);
    expect(store.getRoutes('d1')).toEqual(['f-v', 'sea-br']);
    await put({ deviceId: 'd1', routeIds: ['kf-br'] });
    expect(store.getRoutes('d1')).toEqual(['kf-br']);
    await put({ deviceId: 'd1', routeIds: [] });
    expect(store.countDevices()).toBe(0);
  });

  test('refuses bad requests, and new devices past the cap', async () => {
    expect((await put({ routeIds: [] })).status).toBe(400);
    expect((await put({ deviceId: 'd1' })).status).toBe(400);
    expect((await put({ deviceId: 'x'.repeat(200), routeIds: [] })).status).toBe(400);
    await put({ deviceId: 'd1', routeIds: ['sea-br'] });
    expect((await put({ deviceId: 'd2', routeIds: ['sea-br'] }, { maxDevices: 1 })).status).toBe(503);
    expect((await put({ deviceId: 'd1', routeIds: ['sea-bi'] }, { maxDevices: 1 })).status).toBe(200);
    expect((await put({ deviceId: 'd2', routeIds: [] }, { maxDevices: 1 })).status).toBe(200);
  });
});
