import express from 'express';
import NotificationStore from '../src/notifications/NotificationStore.js';
import LiveActivityStore from '../src/notifications/LiveActivityStore.js';
import { createNotificationRouter } from '../src/notifications/NotificationRoutes.js';
import {
  DEFAULT_NOTIFICATION_LIMITS,
  getNotificationLimits,
  overlongField,
} from '../src/notifications/NotificationLimits.js';

const DAY = 24 * 60 * 60;
const FUTURE = Math.floor(Date.now() / 1000) + 3 * DAY;

let store;
let liveStore;
let server;
let baseUrl;
let warnings;

async function start(limits) {
  store = new NotificationStore(':memory:');
  liveStore = new LiveActivityStore(store.db);
  warnings = [];
  const app = express();
  app.use(express.json());
  app.use('/n', createNotificationRouter(store, liveStore, () => null,
      { ...DEFAULT_NOTIFICATION_LIMITS, ...limits }, { warn: (message) => warnings.push(message) }));
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}/n`;
}

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  store.close();
});

const post = (path, body) => fetch(`${baseUrl}${path}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

const subscription = (deviceId, scheduledDeparture, extra = {}) => ({
  deviceId, routeId: 'sea-bi', direction: 'ES', triggerType: 'departed', scheduledDeparture, ...extra,
});

describe('notification API limits', () => {
  test('caps active subscriptions per device, but a repeat still replaces', async () => {
    await start({ maxActiveSubscriptionsPerDevice: 2 });
    expect((await post('/subscriptions', subscription('d1', FUTURE))).status).toBe(201);
    expect((await post('/subscriptions', subscription('d1', FUTURE + 600))).status).toBe(201);
    expect((await post('/subscriptions', subscription('d1', FUTURE + 1200))).status).toBe(429);
    // Same sailing again replaces the earlier one, so it is allowed at the cap.
    expect((await post('/subscriptions', subscription('d1', FUTURE))).status).toBe(201);
    expect(store.countActiveSubscriptionsForDevice('d1')).toBe(2);
    // Another device has its own allowance.
    expect((await post('/subscriptions', subscription('d2', FUTURE))).status).toBe(201);
  });

  test('refuses new devices past the server-wide cap, but updates known ones', async () => {
    await start({ maxDevices: 1 });
    const token = (deviceId, value) => ({ deviceId, token: value, platform: 'ios', environment: 'sandbox' });
    expect((await post('/register-token', token('d1', 'a'))).status).toBe(204);
    expect((await post('/register-token', token('d2', 'b'))).status).toBe(503);
    expect((await post('/register-token', token('d1', 'c'))).status).toBe(204);
    expect(warnings).toHaveLength(1);
  });

  test('refuses subscriptions past the server-wide cap', async () => {
    await start({ maxActiveSubscriptions: 1 });
    expect((await post('/subscriptions', subscription('d1', FUTURE))).status).toBe(201);
    expect((await post('/subscriptions', subscription('d2', FUTURE))).status).toBe(503);
  });

  test('caps open Live Activities and Live Activity devices', async () => {
    await start({ maxOpenLiveActivities: 1, maxDevices: 1 });
    const live = (deviceId) => ({ deviceId, routeId: 'sea-bi', direction: 'ES', scheduledDeparture: FUTURE,
      environment: 'sandbox' });
    expect((await post('/live-activities', live('d1'))).status).toBe(201);
    expect((await post('/live-activities', live('d2'))).status).toBe(503);
    const startToken = (deviceId) => ({ deviceId, token: 't', environment: 'sandbox' });
    expect((await post('/live-activities/start-token', startToken('d1'))).status).toBe(204);
    expect((await post('/live-activities/start-token', startToken('d2'))).status).toBe(503);
  });

  test('refuses over-long fields instead of storing them', async () => {
    await start({});
    const response = await post('/subscriptions', subscription('x'.repeat(5000), FUTURE));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/deviceId/);
    expect(store.countActiveSubscriptions()).toBe(0);
  });
});

describe('notification pruning', () => {
  test('expires past one-time pings and deletes rows that can no longer do anything', async () => {
    await start({});
    const now = Math.floor(Date.now() / 1000);
    store.createSubscription({ ...subscription('d1', now - 2 * DAY), recurrence: 'once',
      scheduledDepartureTimeKey: '10:00', triggerMinutes: null });
    store.createSubscription({ ...subscription('d1', now - 2 * DAY), recurrence: 'daily',
      scheduledDepartureTimeKey: '10:00', triggerMinutes: null });
    store.createSubscription({ ...subscription('d1', now + DAY), recurrence: 'once',
      scheduledDepartureTimeKey: '11:00', triggerMinutes: null });

    const limits = getNotificationLimits({});
    expect(store.prune(limits, now).expiredOnce).toBe(1);
    expect(store.countActiveSubscriptionsForDevice('d1')).toBe(2); // the daily one and the future one
    // A month later the expired row is deleted.
    expect(store.prune(limits, now + 31 * DAY).inactive).toBe(1);

    liveStore.create({ deviceId: 'd1', environment: 'sandbox', routeId: 'sea-bi', direction: 'ES',
      departingTerminalAbbrev: 'P52', departingName: 'Seattle', arrivingName: 'Bainbridge',
      scheduledDeparture: now - 2 * DAY, status: 'pending' });
    expect(liveStore.endStale(now - DAY)).toBe(1);
    expect(liveStore.countOpen()).toBe(0);
    expect(liveStore.pruneEnded(now + 8 * DAY)).toBe(1);
  });
});

describe('getNotificationLimits', () => {
  test('reads caps from the environment and ignores bad values', () => {
    const limits = getNotificationLimits({ NOTIFICATION_MAX_DEVICES: '10', NOTIFICATION_MAX_SUBSCRIPTIONS_PER_DEVICE: 'x' });
    expect(limits.maxDevices).toBe(10);
    expect(limits.maxActiveSubscriptionsPerDevice).toBe(DEFAULT_NOTIFICATION_LIMITS.maxActiveSubscriptionsPerDevice);
  });

  test('overlongField names the first field over its limit', () => {
    expect(overlongField({ deviceId: 'ok', token: 'y'.repeat(513) })).toBe('token');
    expect(overlongField({ deviceId: 'ok' })).toBeNull();
    expect(overlongField(undefined)).toBeNull();
  });
});
