import crypto from 'crypto';

// WSF's numbers for the Fauntleroy / Vashon / Southworth triangle: its alerts name all of them, and
// riders know it as one route.
const TRIANGLE_ROUTE_IDS = new Set(['13', '14', '15', '29']);
const LAST_SEEN_REFRESH_SECONDS = 60 * 60;
const RETRY_SECONDS = 60;
// An alert that couldn't be delivered for this long is old news.
const GIVE_UP_SECONDS = 60 * 60;
const SEND_BATCH = 20;
const MAX_BODY_LENGTH = 300;

function normalized(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function hash(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

/**
 * Whether an alert is about its route alone (the app's "ROUTE ALERT"), not several routes or the system.
 * @param {object} alert - A RouteAlerts entry.
 * @return {boolean} True for a route-only alert.
 */
export function isRouteOnlyAlert(alert) {
  const routeIds = [...new Set((alert?.AffectedRouteIDs || []).map(String))];
  return alert?.RouteAlertFlag === true &&
    (routeIds.length === 1 || (routeIds.length > 1 && routeIds.every((id) => TRIANGLE_ROUTE_IDS.has(id))));
}

function getRouteName(routeData) {
  const { portWN, portES } = routeData.portData || {};
  return routeData.routeGroupName || [portWN?.TerminalName, portES?.TerminalName].filter(Boolean).join(' / ');
}

function buildPayload(routeId, routeData, alert) {
  const title = normalized(alert.Title);
  const text = normalized(alert.Text);
  const body = [...new Set([title, text].filter(Boolean))].join('\n');
  const characters = [...body];
  return {
    title: getRouteName(routeData) || 'Route alert',
    body: characters.length > MAX_BODY_LENGTH ? `${characters.slice(0, MAX_BODY_LENGTH - 1).join('')}…` : body,
    routeId,
    triggerKey: 'route_alert',
    // An edited alert (same title, new text) replaces the earlier notification on the phone.
    collapseId: hash(title.toLowerCase()),
  };
}

/**
 * Pushes new route-only alerts to the devices that opted in to their route (RouteAlertStore).
 */
class RouteAlertEvaluator {
  constructor(store, pushClient, logger, markTokenDisabled = () => {}) {
    this.store = store;
    this.pushClient = pushClient;
    this.logger = logger;
    this.markTokenDisabled = markTokenDisabled;
    this.sending = false;
  }

  async process(ferryTempoData, now = Math.floor(Date.now() / 1000)) {
    const alerts = Object.entries(ferryTempoData || {}).flatMap(([routeId, routeData]) =>
      (routeData?.RouteAlerts || [])
          .filter((alert) => isRouteOnlyAlert(alert) && (normalized(alert.Title) || normalized(alert.Text)))
          .map((alert) => ({
            routeId,
            alertKey: hash(`${normalized(alert.Title)}|${normalized(alert.Text)}`.toLowerCase()),
            payload: buildPayload(routeId, routeData, alert),
          })));
    const queued = this.store.recordAlerts(alerts, now, LAST_SEEN_REFRESH_SECONDS);
    if (queued) {
      this.logger?.info(`Route alerts: ${queued} pushes queued.`);
    }

    // process runs every few seconds, and a big batch can take longer: one sender at a time.
    if (this.sending) {
      return;
    }
    this.sending = true;
    try {
      let due = this.store.getDuePushes(now, SEND_BATCH);
      while (due.length > 0) {
        await Promise.all(due.map((push) => this.send(push, now)));
        due = this.store.getDuePushes(now, SEND_BATCH);
      }
    } finally {
      this.sending = false;
    }
  }

  /** Sends one push. It always leaves the due list: sent, dropped, or postponed to try again. */
  async send(push, now) {
    if (now - push.createdAt > GIVE_UP_SECONDS) {
      this.store.removePush(push.deviceId, push.alertKey);
      return;
    }
    // Without a token yet (it can register just after the toggle), try again until the alert is old.
    if (!push.token) {
      this.store.postponePush(push.deviceId, push.alertKey, now + RETRY_SECONDS);
      return;
    }
    try {
      const result = await this.pushClient.sendNotification(push.token, JSON.parse(push.payload), {
        platform: push.platform,
        environment: push.environment,
      });
      if (result?.invalidToken) {
        this.markTokenDisabled(push.deviceId);
        this.logger?.warn(`Disabled ${push.platform} push token for device ${push.deviceId}: ${result.reason}`);
      }
      this.store.removePush(push.deviceId, push.alertKey);
    } catch (error) {
      this.logger?.error(`Route alert delivery failed: ${error.message}`);
      this.store.postponePush(push.deviceId, push.alertKey, now + RETRY_SECONDS);
    }
  }
}

export default RouteAlertEvaluator;
