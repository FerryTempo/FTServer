/**
 * NotificationLimits.js
 * =====================
 * Bounds on what the public notification API (/api/v1/notifications) can store. The API has no
 * auth (the app identifies itself by a deviceId it makes up), so without them a script could fill
 * the database on the persistent disk with made-up devices and subscriptions.
 */

const DAY_SECONDS = 24 * 60 * 60;

export const DEFAULT_NOTIFICATION_LIMITS = {
  // Per device. A person sets a handful of pings; 100 leaves plenty of room for daily ones.
  maxActiveSubscriptionsPerDevice: 100,
  // Whole server. Far above real use; reaching them means abuse, and new devices get a 503.
  maxDevices: 50000,
  maxActiveSubscriptions: 200000,
  maxOpenLiveActivities: 20000,
  // Pruning: rows that can no longer do anything.
  onceSubscriptionGraceSeconds: DAY_SECONDS, // a one-time ping whose sailing was over a day ago
  inactiveRetentionSeconds: 30 * DAY_SECONDS, // cancelled or replaced subscriptions
  firedRetentionSeconds: 14 * DAY_SECONDS, // sent-ping records (they only stop a repeat)
  endedLiveActivityRetentionSeconds: 7 * DAY_SECONDS,
  // Alerts missing from the feeds this long: the same words again are a new alert. Long enough to ride out
  // a feed outage without pushing everything again.
  seenRouteAlertRetentionSeconds: DAY_SECONDS,
  disabledTokenRetentionSeconds: 90 * DAY_SECONDS, // tokens APNs or FCM rejected
};

// Longest accepted value of each request field, before HTML escaping. APNs tokens are 64 hex
// characters (push-to-start and update tokens ~160); FCM tokens are ~160-200 characters.
export const FIELD_MAX_LENGTHS = {
  deviceId: 128,
  token: 512,
  platform: 16,
  environment: 16,
  appVersion: 64,
  routeId: 32,
  direction: 8,
  departingTerminalAbbrev: 16,
  arrivingTerminalAbbrev: 16,
  departingName: 128,
  arrivingName: 128,
  triggerType: 32,
  recurrence: 16,
};

function positiveIntegerOr(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * The limits, with the caps overridable from the environment.
 * @param {object} env - Usually process.env.
 * @return {object} Limits.
 */
export function getNotificationLimits(env = {}) {
  const defaults = DEFAULT_NOTIFICATION_LIMITS;
  return {
    ...defaults,
    maxActiveSubscriptionsPerDevice: positiveIntegerOr(env.NOTIFICATION_MAX_SUBSCRIPTIONS_PER_DEVICE,
        defaults.maxActiveSubscriptionsPerDevice),
    maxDevices: positiveIntegerOr(env.NOTIFICATION_MAX_DEVICES, defaults.maxDevices),
    maxActiveSubscriptions: positiveIntegerOr(env.NOTIFICATION_MAX_ACTIVE_SUBSCRIPTIONS,
        defaults.maxActiveSubscriptions),
    maxOpenLiveActivities: positiveIntegerOr(env.NOTIFICATION_MAX_OPEN_LIVE_ACTIVITIES,
        defaults.maxOpenLiveActivities),
  };
}

/**
 * The first field of an object (a body or query) that is longer than allowed.
 * @param {object} values - Request body or query.
 * @return {string|null} The field's name, or null when all fit.
 */
export function overlongField(values = {}) {
  for (const [field, maxLength] of Object.entries(FIELD_MAX_LENGTHS)) {
    const value = values?.[field];
    if (value !== undefined && value !== null && `${value}`.length > maxLength) {
      return field;
    }
  }
  return null;
}
