import { sailingIsOver } from './SailingPhase.js';
import express from 'express';
import validator from 'validator';
import routeFTData from '../../data/RouteFTData.js';
import {
  allowedEtaMinutes,
  notificationRecurrences,
  notificationTriggerTypes,
} from './NotificationTypes.js';
import { getScheduledDepartureTimeKey } from './NotificationEvaluator.js';
import { DEFAULT_NOTIFICATION_LIMITS, overlongField } from './NotificationLimits.js';

function cleanString(value) {
  return validator.escape(`${value ?? ''}`.trim());
}

function parsePositiveInteger(value) {
  const numberValue = Number(value);
  if (!Number.isInteger(numberValue) || numberValue <= 0) {
    return null;
  }
  return numberValue;
}

function validateSubscription(body) {
  const routeId = cleanString(body.routeId);
  const direction = cleanString(body.direction);
  const triggerType = cleanString(body.triggerType);
  const recurrence = cleanString(body.recurrence || notificationRecurrences.once);
  const scheduledDeparture = parsePositiveInteger(body.scheduledDeparture);
  const triggerMinutes = triggerType === notificationTriggerTypes.eta ?
    parsePositiveInteger(body.triggerMinutes) :
    null;

  if (!routeFTData.hasOwnProperty(routeId)) {
    return { error: 'Unknown routeId.' };
  }
  if (!['ES', 'WN'].includes(direction)) {
    return { error: 'direction must be ES or WN.' };
  }
  if (!Object.values(notificationTriggerTypes).includes(triggerType)) {
    return { error: 'Unsupported triggerType.' };
  }
  if (triggerType === notificationTriggerTypes.eta && !allowedEtaMinutes.includes(triggerMinutes)) {
    return { error: 'triggerMinutes must be one of the supported ETA buckets.' };
  }
  if (!Object.values(notificationRecurrences).includes(recurrence)) {
    return { error: 'recurrence must be once or daily.' };
  }
  if (!scheduledDeparture) {
    return { error: 'scheduledDeparture must be an epoch timestamp in seconds.' };
  }

  return {
    subscription: {
      deviceId: cleanString(body.deviceId),
      routeId,
      direction,
      departingTerminalAbbrev: cleanString(body.departingTerminalAbbrev),
      arrivingTerminalAbbrev: cleanString(body.arrivingTerminalAbbrev),
      scheduledDeparture,
      scheduledDepartureTimeKey: getScheduledDepartureTimeKey(scheduledDeparture),
      triggerType,
      triggerMinutes,
      recurrence,
    },
  };
}

/**
 * @param {object} store - NotificationStore.
 * @param {object} liveActivityStore - LiveActivityStore.
 * @param {Function} getFerryTempoData - Returns the latest route data.
 * @param {object} limits - Caps (NotificationLimits.js).
 * @param {object} logger - Logger, for caps being reached.
 * @param {object} routeAlertStore - RouteAlertStore.
 * @return {object} Express router.
 */
export function createNotificationRouter(store, liveActivityStore, getFerryTempoData = () => null,
    limits = DEFAULT_NOTIFICATION_LIMITS, logger = null, routeAlertStore = null) {
  const router = express.Router();

  // Over-long fields are refused rather than stored (the body limit alone allows 100 KB a field).
  router.use((req, res, next) => {
    const field = overlongField(req.body) || overlongField(req.query);
    if (field) {
      res.status(400).json({ error: `${field} is too long.` });
      return;
    }
    next();
  });

  // A whole-server cap reached means abuse, not use: refuse, and say so in the log (at most hourly).
  let lastCapWarning = 0;
  const refuseAtCapacity = (res, what) => {
    const now = Date.now();
    if (logger && now - lastCapWarning > 60 * 60 * 1000) {
      lastCapWarning = now;
      logger.warn(`Notification API at capacity: ${what}. Refusing new ones.`);
    }
    res.status(503).json({ error: 'Notifications are at capacity. Try again later.' });
  };

  router.post('/register-token', (req, res) => {
    const deviceId = cleanString(req.body.deviceId);
    const token = cleanString(req.body.token);
    const platform = cleanString(req.body.platform || 'ios');
    const environment = cleanString(req.body.environment || 'production');

    if (!deviceId || !token) {
      res.status(400).json({ error: 'deviceId and token are required.' });
      return;
    }
    if (!['ios', 'android'].includes(platform)) {
      res.status(400).json({ error: 'platform must be ios or android.' });
      return;
    }
    if (!['sandbox', 'production'].includes(environment)) {
      res.status(400).json({ error: 'environment must be sandbox or production.' });
      return;
    }

    if (!store.hasPushToken(deviceId) && store.countPushTokens() >= limits.maxDevices) {
      refuseAtCapacity(res, `${limits.maxDevices} devices`);
      return;
    }

    store.upsertPushToken({
      deviceId,
      token,
      platform,
      environment,
      appVersion: cleanString(req.body.appVersion),
    });
    res.status(204).end();
  });

  router.post('/subscriptions', (req, res) => {
    const { subscription, error } = validateSubscription(req.body);
    if (error) {
      res.status(400).json({ error });
      return;
    }
    if (!subscription.deviceId) {
      res.status(400).json({ error: 'deviceId is required.' });
      return;
    }

    // A one-time ping needs a sailing still to come or crossing; daily ones repeat.
    if (subscription.recurrence === notificationRecurrences.once && sailingIsOver(
        getFerryTempoData(), subscription.routeId, subscription.direction, subscription.scheduledDeparture)) {
      res.status(409).json({ error: 'That sailing is over.' });
      return;
    }

    // One or the other: a one-time ping ends the sailing's Live Activity.
    if (subscription.recurrence === notificationRecurrences.once) {
      liveActivityStore?.endForSailing(subscription.deviceId, subscription.routeId, subscription.scheduledDeparture);
    }
    if (store.countActiveSubscriptions() >= limits.maxActiveSubscriptions) {
      refuseAtCapacity(res, `${limits.maxActiveSubscriptions} active subscriptions`);
      return;
    }
    const created = store.createSubscriptionWithinLimit(subscription, limits.maxActiveSubscriptionsPerDevice);
    if (!created) {
      res.status(429).json({
        error: `A device can have at most ${limits.maxActiveSubscriptionsPerDevice} notifications. Remove some first.`,
      });
      return;
    }
    res.status(201).json(created);
  });

  router.get('/subscriptions/:deviceId', (req, res) => {
    res.json(store.getSubscriptionsForDevice(cleanString(req.params.deviceId)));
  });

  router.delete('/subscriptions/:subscriptionId', (req, res) => {
    const subscriptionId = parsePositiveInteger(req.params.subscriptionId);
    const deviceId = cleanString(req.query.deviceId);
    if (!subscriptionId || !deviceId) {
      res.status(400).json({ error: 'subscriptionId and deviceId are required.' });
      return;
    }

    if (!store.deactivateSubscription(subscriptionId, deviceId)) {
      res.status(404).json({ error: 'Subscription not found.' });
      return;
    }
    res.status(204).end();
  });

  // Route alerts: replaces the routes whose new route-only alerts the device is pushed. Empty turns them off.
  // Routes this server doesn't know are left out, so a newer app still gets the rest.
  router.put('/route-alerts', (req, res) => {
    const deviceId = cleanString(req.body.deviceId);
    if (!deviceId || !Array.isArray(req.body.routeIds)) {
      res.status(400).json({ error: 'deviceId and a routeIds array are required.' });
      return;
    }
    const routeIds = [...new Set(req.body.routeIds)]
        .filter((routeId) => typeof routeId === 'string' && Object.hasOwn(routeFTData, routeId));
    if (routeIds.length > 0 && routeAlertStore.getRoutes(deviceId).length === 0 &&
        routeAlertStore.countDevices() >= limits.maxDevices) {
      refuseAtCapacity(res, `${limits.maxDevices} route alert devices`);
      return;
    }
    routeAlertStore.setRoutes(deviceId, routeIds);
    res.json({ routeIds });
  });

  router.post('/live-activities/start-token', (req, res) => {
    const deviceId = cleanString(req.body.deviceId);
    const token = cleanString(req.body.token);
    const environment = cleanString(req.body.environment || 'production');
    if (!deviceId || !token || !['sandbox', 'production'].includes(environment)) {
      res.status(400).json({ error: 'deviceId, token and a sandbox or production environment are required.' });
      return;
    }

    if (!liveActivityStore.hasStartToken(deviceId) && liveActivityStore.countStartTokens() >= limits.maxDevices) {
      refuseAtCapacity(res, `${limits.maxDevices} Live Activity devices`);
      return;
    }
    liveActivityStore.upsertStartToken({ deviceId, token, environment });
    res.status(204).end();
  });

  // A tracked sailing. startedOnDevice: the app already started the activity (it sends its token next);
  // otherwise the server starts it with push-to-start before departure.
  router.post('/live-activities', (req, res) => {
    const deviceId = cleanString(req.body.deviceId);
    const routeId = cleanString(req.body.routeId);
    const direction = cleanString(req.body.direction);
    const environment = cleanString(req.body.environment || 'production');
    const scheduledDeparture = parsePositiveInteger(req.body.scheduledDeparture);
    if (!deviceId || !routeFTData.hasOwnProperty(routeId) || !['ES', 'WN'].includes(direction) ||
        !scheduledDeparture || !['sandbox', 'production'].includes(environment)) {
      res.status(400).json({ error: 'deviceId, routeId, direction, scheduledDeparture and environment are required.' });
      return;
    }

    // Only a sailing still to come or crossing can be tracked live.
    if (sailingIsOver(getFerryTempoData(), routeId, direction, scheduledDeparture)) {
      res.status(409).json({ error: 'That sailing is over.' });
      return;
    }

    if (liveActivityStore.countOpen() >= limits.maxOpenLiveActivities) {
      refuseAtCapacity(res, `${limits.maxOpenLiveActivities} open Live Activities`);
      return;
    }

    // One or the other: Live replaces the sailing's one-time pings (daily ones stay, and
    // are skipped while Live runs).
    store.deactivateOnceSubscriptionsForSailing(deviceId, routeId, scheduledDeparture);
    const id = liveActivityStore.create({
      deviceId,
      environment,
      routeId,
      direction,
      departingTerminalAbbrev: cleanString(req.body.departingTerminalAbbrev),
      departingName: cleanString(req.body.departingName),
      arrivingName: cleanString(req.body.arrivingName),
      scheduledDeparture,
      status: req.body.startedOnDevice === true ? 'started' : 'pending',
    });
    res.status(201).json({ id: Number(id) });
  });

  router.post('/live-activities/:id/token', (req, res) => {
    const id = parsePositiveInteger(req.params.id);
    const deviceId = cleanString(req.body.deviceId);
    const token = cleanString(req.body.token);
    if (!id || !deviceId || !token) {
      res.status(400).json({ error: 'id, deviceId and token are required.' });
      return;
    }
    if (!liveActivityStore.setUpdateToken(id, deviceId, token)) {
      res.status(404).json({ error: 'Live Activity not found.' });
      return;
    }
    res.status(204).end();
  });

  router.delete('/live-activities', (req, res) => {
    const deviceId = cleanString(req.query.deviceId);
    const routeId = cleanString(req.query.routeId);
    const scheduledDeparture = parsePositiveInteger(req.query.scheduledDeparture);
    if (!deviceId || !routeId || !scheduledDeparture) {
      res.status(400).json({ error: 'deviceId, routeId and scheduledDeparture are required.' });
      return;
    }
    liveActivityStore.endForSailing(deviceId, routeId, scheduledDeparture);
    res.status(204).end();
  });

  return router;
}

