/**
 * App.js
 * =========
 * Essentially the "controller" of the MVC framework.
 * Handles requests, stores data, catches errors.
 */
import 'dotenv/config';
import { createGen1Progress } from './legacy/gen1/Progress.js';
import express from 'express';
import compression from 'compression';
import Database from 'better-sqlite3';
import {
  fetchReferenceSailings,
  fetchReferenceScheduleRoutes,
  fetchScheduleCacheFlushDate,
  fetchScheduleAlertData,
  fetchScheduleData,
  fetchTerminalBulletinData,
  fetchTerminalLocationData,
  fetchTerminalSailingSpaceData,
  fetchVesselData,
} from './WSDOT.js';
import FerryTempo, { debugProgress } from './FerryTempo.js';
import { buildReferenceSchedules, getActiveSchedRouteId } from './ReferenceSchedules.js';
import Logger from './Logger.js';
import routeFTData from '../data/RouteFTData.js';
import routeGroupData from '../data/RouteGroupData.js';
import {
  buildReferenceScheduleGroupResponse,
  buildRouteGroupResponse,
  buildDeviceRouteData,
  getDebugRouteSections,
  isKnownRouteOrRouteGroup,
  isRouteGroupLeg,
  resolveRouteView,
  ROUTE_VIEWS,
} from './RouteEndpointHelpers.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { dirname } from 'path';
import { Worker } from 'worker_threads';
import { join } from 'path';
import {
  compareAISData,
  getEpochSecondsFromWSDOT,
  getRouteFromTerminals,
  getSailingDayId,
  getTimeFromEpochSeconds,
  getCurrentEpochSeconds,
} from './Utils.js';
import { getOpenWeatherData, processOpenWeatherData } from './OpenWeather.js';
import validator from 'validator';  // for validating input
import NotificationStore from './notifications/NotificationStore.js';
import { startStatePersistence } from './StatePersistence.js';
import NotificationEvaluator from './notifications/NotificationEvaluator.js';
import LiveActivityStore from './notifications/LiveActivityStore.js';
import LiveActivityEvaluator from './notifications/LiveActivityEvaluator.js';
import RouteAlertStore from './notifications/RouteAlertStore.js';
import RouteAlertEvaluator from './notifications/RouteAlertEvaluator.js';
import ApnsClient from './notifications/ApnsClient.js';
import FcmClient from './notifications/FcmClient.js';
import PushClients from './notifications/PushClients.js';
import { getAttentionItems } from './attention/AttentionItems.js';
import { createNotificationRouter } from './notifications/NotificationRoutes.js';
import { getNotificationLimits } from './notifications/NotificationLimits.js';
import DeviceTracker, { ACTIVE_WINDOW_SECONDS } from './DeviceTracker.js';
import { createUpdateCheckPruner, getUpdateCheckRetentionOptions } from './UpdateCheckRetention.js';
import GeoLocator from './GeoLocator.js';
import { isWsfRoute } from '../data/systems/SystemRoutes.js';
import {getAudit} from './systems/SailingAudit.js';
import {
  buildSystemReferenceSchedule,
  getSystemDebug,
  updatePositions as updateSystemPositions,
  updateFeedAlerts,
  updateSystemMessage,
  getPositionHistory,
  updateTripUpdates,
} from './systems/SystemVessels.js';
import { activeAlertsByRoute, fetchAlerts, fetchVehiclePositions } from './systems/GtfsRealtime.js';
import { fetchKCWTFeed } from './systems/KCWTFeed.js';
import { fetchKitsapPositions, fetchKitsapTripUpdates, KITSAP_ALERTS_URL } from './systems/KitsapFeed.js';
import { fetchSf511Alerts, fetchSf511Positions } from './systems/SF511.js';
import { systemFeeds } from './systems/GtfsTimetableBuilder.js';
import { mergeSystemPass } from './systems/SystemPass.js';
import { startSourceChecks } from './systems/ServiceChanges.js';
import { startTimetableRefresh } from './systems/TimetableRefresh.js';
import { environmentHandler, prewarmEnvironment } from './environment/EnvironmentData.js';
import { getTemperature } from './environment/Weather.js';
import { getSolarEdgeConfig, CHECK_SECONDS as SOLAR_CHECK_SECONDS, SolarEdge } from './SolarEdge.js';
import { createSolarEdgeRouter } from './SolarEdgeRoutes.js';
import DebugSnapshots, { SNAPSHOT_PARTS, sendGzippedJson } from './DebugSnapshots.js';
import DepartureLog from './DepartureLog.js';
import {
  errorHandler,
  healthHandler,
  installProcessHandlers,
  requireDebugAuth,
  robotsTxt,
} from './HttpHardening.js';
import zlib from 'zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PORT = process.env.PORT || 8080;
const app = express();
const gen1Progress = createGen1Progress(); // Temporary Gen 1 compatibility.
const deviceTracker = new DeviceTracker();
const geoLocator = new GeoLocator();
geoLocator.start();
const fetchInterval = 5000;
const scheduleFetchInterval = 600000;
const referenceScheduleFetchInterval = 86400000;
const scheduleAlertFetchInterval = 600000;
const terminalBulletinFetchInterval = 600000;
const terminalLocationFetchInterval = 86400000;
const terminalSailingSpaceFetchInterval = 5000;
const appVersion = process.env.npm_package_version;
const logger = new Logger();
installProcessHandlers(logger);
const notificationStore = new NotificationStore();
const apnsClient = new ApnsClient(logger);
const liveActivityStore = new LiveActivityStore(notificationStore.db);
const liveActivityEvaluator = new LiveActivityEvaluator(liveActivityStore, apnsClient, logger);
const pushClients = new PushClients({
  ios: apnsClient,
  android: new FcmClient(logger),
});
const notificationEvaluator = new NotificationEvaluator(notificationStore, pushClients, logger, liveActivityStore);
const routeAlertStore = new RouteAlertStore(notificationStore.db);
const routeAlertEvaluator = new RouteAlertEvaluator(routeAlertStore, pushClients, logger,
    (deviceId) => notificationStore.markTokenDisabled(deviceId));
// The latest processed data, served by the route endpoints from memory (debugSnapshots keeps the last
// few, gzipped, for /debug). {saveDate, ferryTempoData}; null until the first WSDOT poll completes.
let latestSnapshot = null;
const debugSnapshots = new DebugSnapshots();
// For investigation only: when each WSF departure reached us, for /debug/departures.
const departureLog = new DepartureLog({logger});
// One vessel poll at a time: overlapping polls could finish out of order and process older data last.
let vesselFetchInFlight = false;
let latestAisData = null;
let latestScheduleData = null;
let latestScheduleTripDate = null;
let scheduleFetchInFlight = false;
let latestReferenceSchedules = null;
let latestReferenceScheduleCacheFlushDate = null;
let referenceScheduleFetchInFlight = false;
let latestScheduleAlertData = null;
let scheduleAlertFetchInFlight = false;
let latestTerminalBulletinData = null;
let terminalBulletinFetchInFlight = false;
let latestTerminalLocationData = null;
let terminalLocationFetchInFlight = false;
let latestTerminalSailingSpaceData = null;
let terminalSailingSpaceFetchInFlight = false;
const vesselPositionState = new Map();
const sailingAnomalies = [];
const maxSailingAnomalies = 50;
const triangleLegAbbreviations = new Set(['f-v', 's-v', 'f-s']);
const wsfTriangleRouteAbbreviations = new Set(['f-v-s', 'f-v', 's-v', 'f-s']);

function getRouteAbbreviationFromVessel(vessel) {
  const routeAbbreviation = vessel.OpRouteAbbrev?.[0];
  if (wsfTriangleRouteAbbreviations.has(routeAbbreviation)) {
    const terminalRoute = getRouteFromTerminals(vessel.DepartingTerminalName, vessel.ArrivingTerminalName);
    if (triangleLegAbbreviations.has(terminalRoute)) {
      return terminalRoute;
    }
    return triangleLegAbbreviations.has(routeAbbreviation) ? routeAbbreviation : null;
  }
  if (routeAbbreviation && routeFTData[routeAbbreviation]) {
    return routeAbbreviation;
  }
  return null;
}

function getVesselStateKey(vessel) {
  return vessel.VesselID || vessel.Mmsi || vessel.VesselName;
}

function formatAnomalyTime(epochSeconds) {
  if (!epochSeconds) {
    return 'unknown';
  }
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(new Date(epochSeconds * 1000));
}

function recordSailingAnomaly(anomaly) {
  const duplicate = sailingAnomalies[0] &&
      sailingAnomalies[0].vesselKey === anomaly.vesselKey &&
      sailingAnomalies[0].routeAbbreviation === anomaly.routeAbbreviation &&
      sailingAnomalies[0].oldPosition === anomaly.oldPosition &&
      sailingAnomalies[0].newPosition === anomaly.newPosition;
  if (duplicate) {
    return;
  }

  sailingAnomalies.unshift(anomaly);
  if (sailingAnomalies.length > maxSailingAnomalies) {
    sailingAnomalies.length = maxSailingAnomalies;
  }
  logger.warn(
      `Route anomaly: ${anomaly.vesselName} changed position on ${anomaly.routeAbbreviation} ` +
      `from ${anomaly.oldPosition} to ${anomaly.newPosition}`,
  );
}

function updateSailingAnomalies(vesselData) {
  if (!Array.isArray(vesselData)) {
    return;
  }

  for (const vessel of vesselData) {
    const vesselKey = getVesselStateKey(vessel);
    const routeAbbreviation = getRouteAbbreviationFromVessel(vessel);
    const position = vessel.VesselPositionNum;
    if (!vesselKey || !routeAbbreviation || position === null || position === undefined) {
      continue;
    }

    const observedAt = getEpochSecondsFromWSDOT(vessel.TimeStamp) || Math.floor(Date.now() / 1000);
    const nextState = {
      routeAbbreviation,
      position,
      vesselName: vessel.VesselName,
      departingTerminalName: vessel.DepartingTerminalName,
      arrivingTerminalName: vessel.ArrivingTerminalName,
      observedAt,
    };
    const previousState = vesselPositionState.get(vesselKey);
    if (previousState &&
        previousState.routeAbbreviation === routeAbbreviation &&
        previousState.position !== position) {
      recordSailingAnomaly({
        observedAt,
        observedAtDisplay: formatAnomalyTime(observedAt),
        routeAbbreviation,
        vesselKey,
        vesselId: vessel.VesselID,
        mmsi: vessel.Mmsi,
        vesselName: vessel.VesselName,
        oldPosition: previousState.position,
        newPosition: position,
        oldDepartingTerminalName: previousState.departingTerminalName,
        oldArrivingTerminalName: previousState.arrivingTerminalName,
        newDepartingTerminalName: vessel.DepartingTerminalName,
        newArrivingTerminalName: vessel.ArrivingTerminalName,
      });
    }

    vesselPositionState.set(vesselKey, nextState);
  }
}

function getRouteAnomalySummary() {
  const summary = {};
  for (const routeAbbreviation of Object.keys(routeFTData)) {
    const routeAnomalies = sailingAnomalies.filter((anomaly) => {
      return anomaly.routeAbbreviation === routeAbbreviation;
    });
    summary[routeAbbreviation] = {
      count: routeAnomalies.length,
      latest: routeAnomalies[0] || null,
    };
  }
  return summary;
}

const allowedCorsOrigins = new Set([
  'https://ferrytempo.com',
  'https://www.ferrytempo.com',
]);

function allowFerryTempoRouteCors(request, response, next) {
  const origin = request.headers.origin;
  if (allowedCorsOrigins.has(origin)) {
    response.setHeader('Access-Control-Allow-Origin', origin);
    response.setHeader('Vary', 'Origin');
    response.setHeader('Access-Control-Allow-Methods', 'GET');
  }
  next();
}

// array used to track the existing versions and the update files
const spiffsUpdates = {
  "PointsOfSail_8M" : {
  }
};

const firmwareUpdates = {
  // FTClient 2.2.0 (2026-11-08): offered to every clock on 2.0.x or 2.1.0. One image per model.
  // 2.2.0 renamed three models; clocks before it report the old names (PorthoroleWPCC,
  // PorthoroleWPCCinvert, SPEEDBOAT), so those keys point at the renamed models' images.
  "PointsOfSail_8M" : {
    "2.0.0": "FTC_PointsOfSail_8M_2.2.0_2026_11_08.bin",
    "2.0.1": "FTC_PointsOfSail_8M_2.2.0_2026_11_08.bin",
    "2.0.2": "FTC_PointsOfSail_8M_2.2.0_2026_11_08.bin",
    "2.1.0": "FTC_PointsOfSail_8M_2.2.0_2026_11_08.bin",
  },
  "Porthorole_2M" : {
    "2.0.0": "FTC_Porthorole_2M_2.2.0_2026_11_08.bin",
    "2.0.1": "FTC_Porthorole_2M_2.2.0_2026_11_08.bin",
    "2.0.2": "FTC_Porthorole_2M_2.2.0_2026_11_08.bin",
    "2.1.0": "FTC_Porthorole_2M_2.2.0_2026_11_08.bin",
  },
  "Porthorole_4M" : {
    "2.0.0": "FTC_Porthorole_4M_2.2.0_2026_11_08.bin",
    "2.0.1": "FTC_Porthorole_4M_2.2.0_2026_11_08.bin",
    "2.0.2": "FTC_Porthorole_4M_2.2.0_2026_11_08.bin",
    "2.1.0": "FTC_Porthorole_4M_2.2.0_2026_11_08.bin",
  },
  "PorthoroleWPCC" : {
    "2.0.0": "FTC_Porthorole_4M_WPCC_2.2.0_2026_11_08.bin",
    "2.0.1": "FTC_Porthorole_4M_WPCC_2.2.0_2026_11_08.bin",
    "2.0.2": "FTC_Porthorole_4M_WPCC_2.2.0_2026_11_08.bin",
    "2.1.0": "FTC_Porthorole_4M_WPCC_2.2.0_2026_11_08.bin",
  },
  "PorthoroleWPCCinvert" : {
    "2.0.0": "FTC_Porthorole_4M_WPCC_Invert_2.2.0_2026_11_08.bin",
    "2.0.1": "FTC_Porthorole_4M_WPCC_Invert_2.2.0_2026_11_08.bin",
    "2.0.2": "FTC_Porthorole_4M_WPCC_Invert_2.2.0_2026_11_08.bin",
    "2.1.0": "FTC_Porthorole_4M_WPCC_Invert_2.2.0_2026_11_08.bin",
  },
  "SPEEDBOAT" : {
    "2.0.0": "FTC_SpeedBoats_4M_2.2.0_2026_11_08.bin",
    "2.0.1": "FTC_SpeedBoats_4M_2.2.0_2026_11_08.bin",
    "2.0.2": "FTC_SpeedBoats_4M_2.2.0_2026_11_08.bin",
    "2.1.0": "FTC_SpeedBoats_4M_2.2.0_2026_11_08.bin",
  },
};

// Verify that the API Key is defined before starting up.
const key = `${process.env.WSDOT_API_KEY}`;
if ((key == undefined) || (key == 'undefined') || (key == null)) {
  logger.error('API key is not defined. Make sure you have WSDOT_API_KEY defined in your .env file.');
  process.exit(-1);
}

// Set up SQLite database.
const db = new Database(':memory:');
db.pragma('journal_mode = WAL');
process.on('exit', () => db.close());
db.exec(`
  CREATE TABLE WeatherData (
    id INTEGER PRIMARY KEY,
    saveDate INTEGER,
    openWeather JSON,
    weatherData JSON
  )
`);
db.exec(`
  CREATE TABLE UpdateChecks (
    id INTEGER PRIMARY KEY,
    saveDate INTEGER,
    deviceKey TEXT,
    deviceCid TEXT,
    ipAddress TEXT,
    flashVersion TEXT,
    spiffsVersion TEXT,
    clientEnv TEXT,
    hardwareModel TEXT,
    updateType TEXT,
    updateAvailable INTEGER
  )
`);

const insertUpdateCheck = db.prepare(`
  INSERT INTO UpdateChecks (
    saveDate,
    deviceKey,
    deviceCid,
    ipAddress,
    flashVersion,
    spiffsVersion,
    clientEnv,
    hardwareModel,
    updateType,
    updateAvailable
  ) VALUES (
    @saveDate,
    @deviceKey,
    @deviceCid,
    @ipAddress,
    @flashVersion,
    @spiffsVersion,
    @clientEnv,
    @hardwareModel,
    @updateType,
    @updateAvailable
  )
`);

// Every device update check adds a row, so bound the table (#164).
const pruneUpdateChecks = createUpdateCheckPruner(db, getUpdateCheckRetentionOptions(process.env));

const selectUpdateChecksForSummary = db.prepare(`
  SELECT
    saveDate,
    deviceKey,
    deviceCid,
    ipAddress,
    flashVersion,
    spiffsVersion,
    clientEnv,
    hardwareModel,
    updateType,
    updateAvailable
  FROM UpdateChecks
  ORDER BY saveDate DESC, id DESC
`);

const selectRecentUpdateChecks = db.prepare(`
  SELECT
    saveDate,
    deviceKey,
    deviceCid,
    ipAddress,
    flashVersion,
    spiffsVersion,
    clientEnv,
    hardwareModel,
    updateType,
    updateAvailable
  FROM UpdateChecks
  ORDER BY id DESC
  LIMIT 500
`);

// Each device's most recent update check, for the model and versions it reported.
const selectLatestUpdateCheckByCid = db.prepare(`
  SELECT
    deviceCid,
    hardwareModel,
    flashVersion,
    spiffsVersion,
    MAX(id) AS id
  FROM UpdateChecks
  WHERE deviceCid != ''
  GROUP BY deviceCid
`);

// FerryClocks and Gen 1 devices: route data for a clock (`cid` or view=device) and the update checks.
function isDeviceRequest(request) {
  return Boolean(request.query.cid) || request.query.view === 'device' ||
    /^\/(gen1\/|api\/v1\/(check-update|update)\b)/.test(request.path);
}

function sanitizeQueryValue(value) {
  const normalizedValue = Array.isArray(value) ? value.join(',') : `${value ?? ''}`;
  return validator.escape(normalizedValue);
}

function normalizeIpAddress(ipAddress) {
  const sanitizedIp = sanitizeQueryValue(ipAddress);

  if (sanitizedIp.startsWith('::ffff:')) {
    return sanitizedIp.substring(7);
  }

  return sanitizedIp;
}

function getRequestIp(req) {
  const forwardedFor = req.headers['x-forwarded-for'];
  if (typeof forwardedFor === 'string' && forwardedFor.length > 0) {
    return normalizeIpAddress(forwardedFor.split(',')[0].trim());
  }

  return normalizeIpAddress(req.ip);
}

function getTrackedUpdateRequest(req) {
  const updateType = sanitizeQueryValue(req.query.type).toLowerCase();
  const legacyVersion = sanitizeQueryValue(req.query.version);
  const flashVersion = sanitizeQueryValue(req.query.flashVersion) || legacyVersion;

  return {
    flashVersion,
    spiffsVersion: sanitizeQueryValue(req.query.spiffsVersion),
    cid: sanitizeQueryValue(req.query.cid),
    env: sanitizeQueryValue(req.query.env),
    hw: sanitizeQueryValue(req.query.hw),
    ip: getRequestIp(req),
    type: updateType,
  };
}

function buildDeviceKey(requestInfo) {
  const deviceCid = requestInfo.cid || '';
  if (deviceCid) {
    return `cid:${deviceCid}`;
  }

  const hardwareModel = requestInfo.hw || 'unknown-hw';
  const clientEnv = requestInfo.env || 'unknown-env';
  return `${hardwareModel}|${clientEnv}|ip:${requestInfo.ip}`;
}

function getRequestedVersionByType(requestInfo) {
  if (requestInfo.type === 'flash') {
    return requestInfo.flashVersion;
  }

  if (requestInfo.type === 'spiffs') {
    return requestInfo.spiffsVersion;
  }

  return '';
}

function recordUpdateCheck(req, updateAvailable) {
  const requestInfo = getTrackedUpdateRequest(req);
  const deviceKey = buildDeviceKey(requestInfo);
  const saveDate = Math.floor(Date.now() / 1000);

  insertUpdateCheck.run({
    saveDate,
    deviceKey,
    deviceCid: requestInfo.cid,
    ipAddress: requestInfo.ip,
    flashVersion: requestInfo.flashVersion,
    spiffsVersion: requestInfo.spiffsVersion,
    clientEnv: requestInfo.env,
    hardwareModel: requestInfo.hw,
    updateType: requestInfo.type,
    updateAvailable: updateAvailable ? 1 : 0,
  });

  pruneUpdateChecks(saveDate);
}

function summarizeUpdateChecks(updateChecks) {
  const summaryByDevice = new Map();

  updateChecks.forEach((event) => {
    const existingSummary = summaryByDevice.get(event.deviceKey);
    const updateAvailable = Boolean(event.updateAvailable);

    if (!existingSummary) {
      summaryByDevice.set(event.deviceKey, {
        deviceKey: event.deviceKey,
        deviceCid: event.deviceCid,
        ipAddress: event.ipAddress,
        hardwareModel: event.hardwareModel,
        flashVersion: event.flashVersion,
        spiffsVersion: event.spiffsVersion,
        clientEnv: event.clientEnv,
        updateType: event.updateType,
        updateAvailable,
        firstSeen: event.saveDate,
        lastSeen: event.saveDate,
        requestCount: 1,
      });
      return;
    }

    existingSummary.requestCount += 1;
    existingSummary.firstSeen = Math.min(existingSummary.firstSeen, event.saveDate);
    existingSummary.lastSeen = Math.max(existingSummary.lastSeen, event.saveDate);

    if (!existingSummary.deviceCid && event.deviceCid) {
      existingSummary.deviceCid = event.deviceCid;
    }
    if (event.ipAddress) {
      existingSummary.ipAddress = event.ipAddress;
    }
    if (event.hardwareModel) {
      existingSummary.hardwareModel = event.hardwareModel;
    }
    if (event.clientEnv) {
      existingSummary.clientEnv = event.clientEnv;
    }
    if (event.flashVersion) {
      existingSummary.flashVersion = event.flashVersion;
    }
    if (event.spiffsVersion) {
      existingSummary.spiffsVersion = event.spiffsVersion;
    }
    if (event.updateType) {
      existingSummary.updateType = event.updateType;
    }
    existingSummary.updateAvailable = updateAvailable;
  });

  return Array.from(summaryByDevice.values()).sort((a, b) => b.lastSeen - a.lastSeen);
}

// Set up the Express app.
app.disable('x-powered-by');
app.set('view engine', 'pug');
// Compile each template once. Express only caches them when NODE_ENV is production.
app.set('view cache', true);
// Gzip text responses for clients that ask (Cloudflare does, for browsers and the app). That cuts
// Render's bandwidth; a full route is ~15-20 KB of JSON and gzips to ~3 KB. Device requests are never
// compressed, whatever Cloudflare asks for on their behalf: a FerryClock has ~60 KB of RAM for a
// request and its firmware doesn't inflate gzip. Firmware (octet-stream) isn't compressible anyway, and
// responses that are already gzipped (tides, sky, debug snapshots) are left alone.
app.use(compression({filter: (request, response) => !isDeviceRequest(request) && compression.filter(request, response)}));
app.use(express.json());
app.get('/robots.txt', robotsTxt);
app.get('/healthz', healthHandler(() => latestSnapshot?.saveDate ?? null));
// Everything under /debug, and /export, needs DEBUG_PASSWORD on Render (src/HttpHardening.js).
app.use(['/debug', '/export'], requireDebugAuth());

// Bluebird Village's solar array (src/SolarEdge.js). It follows Ketchum's daylight.
const solarEdgeConfig = getSolarEdgeConfig();
const solarEdge = solarEdgeConfig ? new SolarEdge(solarEdgeConfig, {
  getSunTimes: () => {
    const row = db.prepare('SELECT weatherData FROM WeatherData ORDER BY rowid DESC LIMIT 1').get();
    return row ? JSON.parse(row.weatherData).ketchum?.astronomical ?? null : null;
  },
}) : null;
app.use(createSolarEdgeRouter(solarEdge));
const notificationLimits = getNotificationLimits(process.env);
app.use('/api/v1/notifications', createNotificationRouter(notificationStore, liveActivityStore,
    () => latestSnapshot?.ferryTempoData, notificationLimits, logger, routeAlertStore));

// Hourly: drop notification rows that can no longer do anything (expired one-time pings, cancelled
// subscriptions, old sent-ping records, long-over Live Activities), so the database stays bounded.
const pruneNotifications = () => {
  try {
    const now = getCurrentEpochSeconds();
    const pruned = notificationStore.prune(notificationLimits, now);
    Object.assign(pruned, routeAlertStore.prune(notificationLimits, now));
    pruned.staleLiveActivities = liveActivityStore.endStale(now - notificationLimits.onceSubscriptionGraceSeconds);
    pruned.endedLiveActivities = liveActivityStore.pruneEnded(now - notificationLimits.endedLiveActivityRetentionSeconds);
    if (Object.values(pruned).some((count) => count > 0)) {
      logger.info(`Pruned notification rows: ${JSON.stringify(pruned)}`);
    }
  } catch (error) {
    logger.error(`Notification pruning failed: ${error.message}`);
  }
};
pruneNotifications();
setInterval(pruneNotifications, 60 * 60 * 1000).unref();

app.get('/', (request, response) => {
  const sanitizedVersion = validator.escape(appVersion);  // Escapes HTML special characters
  response.render('index', {
    version: sanitizedVersion,
    // Render sets the deployed commit.
    commit: (process.env.RENDER_GIT_COMMIT || '').slice(0, 7),
    attentionItems: getAttentionItems(getCurrentEpochSeconds()),
    routeAnomalySummary: getRouteAnomalySummary(),
    routeSections: getDebugRouteSections(sailingAnomalies),
  });
});

// The snapshots /debug lists: 10 minutes of 5-second polls.
const debugEventLimit = debugSnapshots.limit;

// Lists the recent snapshots with their sizes. Each one opens on its own (below): building one page
// from all 120 of them at once restarted the server (19 December 2026).
app.get('/debug', (request, response) => {
  const sanitizedVersion = validator.escape(appVersion);
  response.render('debug', {
    events: debugSnapshots.list(),
    limit: debugEventLimit,
    memoryKilobytes: Math.round(debugSnapshots.memoryBytes() / 1024),
    version: sanitizedVersion,
  });
});

// One part of one snapshot, as JSON: /debug/snapshot/<id>/vessels or /debug/snapshot/<id>/ferrytempo.
app.get('/debug/snapshot/:id/:part', (request, response) => {
  const snapshot = debugSnapshots.get(Number(request.params.id), request.params.part);
  if (!snapshot) {
    response.status(404).type('text')
        .send(`No such snapshot (it may have aged out). Parts: ${SNAPSHOT_PARTS.join(', ')}.`);
    return;
  }
  sendGzippedJson(request, response, snapshot.gzipped);
});

// When each recent WSF departure reached us, as JSON, newest first (src/DepartureLog.js).
app.get('/debug/departures', (request, response) => {
  response.json(departureLog.list());
});

// Debug route for debugging and user-friendly routing.
app.get('/debug/weather', (request, response) => {
  const select = db.prepare(`
    SELECT 
      saveDate,
      openWeather,
      weatherData 
    FROM WeatherData
    ORDER BY id DESC`);
  const events = select.all();

  const sanitizedVersion = validator.escape(appVersion);
  response.render('owdebug', { events, version: sanitizedVersion });
});

// Debug route for update-check requests and per-device summaries.
app.get('/debug/updates', (request, response) => {
  const devices = summarizeUpdateChecks(selectUpdateChecksForSummary.all());
  const recentChecks = selectRecentUpdateChecks.all().map((event) => ({
    ...event,
    updateAvailable: Boolean(event.updateAvailable),
  }));

  const sanitizedVersion = validator.escape(appVersion);
  response.render('updates', { devices, recentChecks, version: sanitizedVersion });
});

// Debug route for the devices currently polling route data.
app.get('/debug/devices', (request, response) => {
  const summary = deviceTracker.getSummary();
  const updateChecksByCid = new Map(
      selectLatestUpdateCheckByCid.all().map((check) => [check.deviceCid, check]),
  );
  // The page shows each device's approximate location, never its IP address.
  const devices = summary.devices.map(({ ip, ...device }) => {
    const updateCheck = updateChecksByCid.get(device.cid);
    return {
      ...device,
      location: geoLocator.lookup(ip),
      // Prefer what the device reports on every route request; fall back to its last update
      // check (older firmware, and the setup-files version, which route requests don't carry).
      hardwareModel: device.model || updateCheck?.hardwareModel || '',
      flashVersion: device.version || updateCheck?.flashVersion || '',
      spiffsVersion: updateCheck?.spiffsVersion || '',
    };
  });
  const activeByRoute = Object.entries(summary.activeByRoute)
      .map(([routeId, count]) => ({ routeId, count }))
      .sort((a, b) => b.count - a.count || a.routeId.localeCompare(b.routeId));

  const sanitizedVersion = validator.escape(appVersion);
  response.render('devices', {
    ...summary,
    devices,
    activeByRoute,
    activeWindowMinutes: ACTIVE_WINDOW_SECONDS / 60,
    locationsEnabled: geoLocator.enabled,
    version: sanitizedVersion,
  });
});

app.get('/debug/route/:routeId/reference-schedule', (request, response) => {
  const routeId = validator.escape(request.params.routeId);
  if (!routeFTData.hasOwnProperty(routeId)) {
    response.setHeader('Content-Type', 'text');
    response.writeHead(400);
    response.end(`Unknown debug route requested: ${routeId}`);
    return;
  }

  const referenceSchedule = buildSystemReferenceSchedule(routeId, getCurrentEpochSeconds()) ||
    latestReferenceSchedules?.[routeId];
  if (!referenceSchedule) {
    response.setHeader('Content-Type', 'text');
    response.writeHead(404);
    response.end(`No reference schedule found for debug route: ${routeId}`);
    return;
  }

  response.setHeader('Content-Type', 'application/json');
  response.writeHead(200);
  response.end(JSON.stringify({
    ...referenceSchedule,
    serverVersion: appVersion,
  }));
});

app.get('/debug/route/:routeId', (request, response) => {
  const routeId = validator.escape(request.params.routeId);
  if (!routeFTData.hasOwnProperty(routeId)) {
    response.setHeader('Content-Type', 'text');
    response.writeHead(400);
    response.end(`Unknown debug route requested: ${routeId}`);
    return;
  }

  const result = latestSnapshot;
  if (!result?.ferryTempoData) {
    response.setHeader('Content-Type', 'text');
    response.writeHead(400);
    response.end(`No data available for debug route: ${routeId}`);
    return;
  }

  const ferryTempoData = result.ferryTempoData;

  const routeData = ferryTempoData?.[routeId];
  if (!routeData) {
    response.setHeader('Content-Type', 'text');
    response.writeHead(400);
    response.end(`Unknown debug route requested: ${routeId}`);
    return;
  }

  const view = resolveRouteView(request.query);
  if (view === null) {
    response.setHeader('Content-Type', 'text');
    response.writeHead(400);
    response.end(`Unknown view requested. Use one of: ${ROUTE_VIEWS.join(', ')}.`);
    return;
  }

  const responseRouteData = view === 'device' ?
    buildDeviceRouteData(routeData) :
    routeData;

  response.setHeader('Content-Type', 'application/json');
  response.writeHead(200);
  response.end(JSON.stringify({
    ...responseRouteData,
    lastUpdate: result.saveDate,
    serverVersion: appVersion,
  }));
});

// Export route for downloading the event data as a CSV file: saveDate, vessel data, Ferry Tempo data.
// Streamed one snapshot at a time, so it never holds more than one inflated snapshot in memory.
app.get('/export', (request, response) => {
  const snapshots = debugSnapshots.all();
  if (snapshots.length === 0) {
    response.setHeader('Content-Type', 'text');
    response.status(204).send('No event data available.');
    return;
  }
  response.setHeader('Content-disposition', `attachment; filename=ferry-tempo-events-${snapshots[0].saveDate}.csv`);
  response.set('Content-Type', 'text/csv');
  response.status(200);

  let index = 0;
  let closed = false;
  response.on('close', () => {
    closed = true;
  });
  const writeNext = () => {
    while (!closed && index < snapshots.length) {
      const snapshot = snapshots[index++];
      const row = [
        snapshot.saveDate,
        zlib.gunzipSync(snapshot.parts.vessels.gzipped),
        zlib.gunzipSync(snapshot.parts.ferrytempo.gzipped),
      ].join(',') + (index < snapshots.length ? '\n' : '');
      if (!response.write(row)) {
        response.once('drain', writeNext);
        return;
      }
    }
    if (!closed) {
      response.end();
    }
  };
  writeNext();
});

// Endpoint for fetching route data.
app.get('/api/v1/route/:routeId/reference-schedule', allowFerryTempoRouteCors, (request, response) => {
  const routeId = validator.escape(request.params.routeId);
  if (!isKnownRouteOrRouteGroup(routeId)) {
    response.setHeader('Content-Type', 'text');
    response.writeHead(400);
    response.end(`Unknown route requested: ${routeId}`);
    return;
  }
  if (isRouteGroupLeg(routeId)) {
    response.setHeader('Content-Type', 'text');
    response.writeHead(400);
    response.end(`Triangle leg route requested: ${routeId}. Use /api/v1/route/triangle/reference-schedule.`);
    return;
  }

  // Other systems' timetables are on the server (src/systems), not from WSDOT.
  const systemReferenceSchedule = buildSystemReferenceSchedule(routeId, getCurrentEpochSeconds());
  if (systemReferenceSchedule) {
    response.setHeader('Content-Type', 'application/json');
    response.writeHead(200);
    response.end(JSON.stringify({...systemReferenceSchedule, serverVersion: appVersion}));
    return;
  }

  if (!latestReferenceSchedules) {
    response.setHeader('Content-Type', 'text');
    response.writeHead(503);
    response.end(`No reference schedule available for route: ${routeId}`);
    return;
  }

  const referenceSchedule = routeGroupData.hasOwnProperty(routeId) ?
    buildReferenceScheduleGroupResponse(routeId, latestReferenceSchedules) :
    latestReferenceSchedules[routeId];
  if (!referenceSchedule) {
    response.setHeader('Content-Type', 'text');
    response.writeHead(404);
    response.end(`No reference schedule found for route: ${routeId}`);
    return;
  }

  response.setHeader('Content-Type', 'application/json');
  response.writeHead(200);
  response.end(JSON.stringify({
    ...referenceSchedule,
    serverVersion: appVersion,
  }));
});

app.get('/api/v1/route/:routeId', allowFerryTempoRouteCors, (request, response) => {
  const routeId = validator.escape(request.params.routeId);  // Escape HTML special characters
  if (isRouteGroupLeg(routeId)) {
    response.setHeader('Content-Type', 'text');
    response.writeHead(400);
    response.end(`Triangle leg route requested: ${routeId}. Use /api/v1/route/triangle.`);
    return;
  }

  // `view=device` returns only the fields FerryClocks read; see RouteEndpointHelpers.js.
  const view = resolveRouteView(request.query);
  if (view === null) {
    response.setHeader('Content-Type', 'text');
    response.writeHead(400);
    response.end(`Unknown view requested. Use one of: ${ROUTE_VIEWS.join(', ')}.`);
    return;
  }
  const isDeviceView = view === 'device';

  if (request.query.cid && isKnownRouteOrRouteGroup(routeId)) {
    deviceTracker.record(sanitizeQueryValue(request.query.cid), routeId, getRequestIp(request), getCurrentEpochSeconds(), {
      model: sanitizeQueryValue(request.query.model).slice(0, 64),
      version: sanitizeQueryValue(request.query.version).slice(0, 32),
    });
  }

  const result = latestSnapshot;

  // there is a slight chance that a call from a client could come in before we make the first calls to WSDOT, protect from that.
  if (!result?.ferryTempoData) {
    response.setHeader('Content-Type', 'text');
    response.writeHead(400);
    response.end(`No data available for route: ${routeId}`);
    return;
  }

  const ferryTempoData = result.ferryTempoData;

  const routeData = routeGroupData.hasOwnProperty(routeId) ?
    buildRouteGroupResponse(routeId, ferryTempoData, isDeviceView) :
    ferryTempoData?.[routeId];

  if (routeData) {
    const responseRouteData = isDeviceView && !routeGroupData.hasOwnProperty(routeId) ?
      buildDeviceRouteData(routeData) :
      routeData;

    response.setHeader('Content-Type', 'application/json');
    response.writeHead(200);
    response.end(JSON.stringify({
      ...responseRouteData,
      lastUpdate: result.saveDate,
      serverVersion: appVersion,
    }));
  } else {
    response.setHeader('Content-Type', 'text');
    response.writeHead(400);
    response.end(`Unknown route requested: ${routeId}`);
  }
});

// A terminal's temperature for the app (NWS, cached per terminal; src/environment/Weather.js). The
// terminal's coordinates come from the route data (the route's own, else any route serving it).
app.get('/api/v1/route/:routeId/weather/:terminalAbbrev', async (request, response) => {
  const routeId = String(request.params.routeId || '');
  const terminalAbbrev = String(request.params.terminalAbbrev || '').toUpperCase();
  const routes = latestSnapshot?.ferryTempoData || {};
  const portsOf = (routeData) => Object.values(routeData?.portData || {});
  const port = [...portsOf(routes[routeId]), ...Object.values(routes).flatMap(portsOf)].find((candidate) =>
    String(candidate.TerminalAbbrev).toUpperCase() === terminalAbbrev &&
    Number.isFinite(candidate.TerminalLatitude) && Number.isFinite(candidate.TerminalLongitude));
  if (!port) {
    response.status(404).type('text').send(`No location for terminal ${terminalAbbrev}`);
    return;
  }
  try {
    const reading = await getTemperature(port.TerminalLatitude, port.TerminalLongitude);
    response.setHeader('Cache-Control', 'public, max-age=300');
    response.json({routeId, terminalAbbrev: port.TerminalAbbrev, ...reading, serverVersion: appVersion});
  } catch (error) {
    response.status(503).type('text').send(`No temperature for ${terminalAbbrev}: ${error.message}`);
  }
});

// Celestide's tides and sky by the app's resource names (src/environment).
app.get('/api/v1/tides/:resource/:year', environmentHandler('tides', logger));
app.get('/api/v1/sky/:resource/:year', environmentHandler('sky', logger));

// Endpoint to provide sunrise and sunset times for a given city. For now it always returns Bainbridge times.
app.get('/api/v1/sun-times/:city', (request, response) => {
  let city = validator.escape(request.params.city).toLowerCase();  // Escape HTML special characters
  logger.debug(`Sun times request for city: ${city}`);
  const select = db.prepare(`
    SELECT 
      saveDate,
      weatherData
    FROM WeatherData
    ORDER BY rowid DESC LIMIT 1`);
  const result = select.get();
  if (result === undefined || result.weatherData == null) {
    response.setHeader('Content-Type', 'text');
    response.writeHead(400);
    response.end(`No weather data available for city: ${city}`);
    return;
  }

  let weatherData;
  try {
    weatherData = JSON.parse(result.weatherData);
  } catch (error) {
    response.setHeader('Content-Type', 'text');
    response.writeHead(500);
    response.end(`Malformed weather payload for city: ${city}`);
    return;
  }
  
  const timeZone = 'America/Los_Angeles';
  if (weatherData && typeof weatherData === 'object' && weatherData.hasOwnProperty(city)) {
    response.setHeader('Content-Type', 'application/json');
    response.writeHead(200);
    response.end(JSON.stringify({
      sunrise: getTimeFromEpochSeconds(weatherData[city]['astronomical'].sunrise, timeZone),
      sunset: getTimeFromEpochSeconds(weatherData[city]['astronomical'].sunset, timeZone), 
      lastUpdate: result.saveDate,
      serverVersion: appVersion,
    }));
  } else {
    response.setHeader('Content-Type', 'text');
    response.writeHead(400);
    response.end(`Unknown city requested: ${city}`);
  }
});

// Other systems' boats (positions, sources, sailing state) and timetables (src/systems).
app.get('/debug/systems', (request, response) => {
  response.setHeader('Content-Type', 'application/json');
  response.writeHead(200);
  response.end(JSON.stringify(getSystemDebug(getCurrentEpochSeconds()), null, 2));
});

// The server's memory, in MB (Render restarts it past its limit), and how long it has run.
// The AIS worker's own heap (it reports it every minute).
let aisWorkerHeap = null;
function memoryMegabytes() {
  return {
    ...Object.fromEntries(Object.entries(process.memoryUsage()).map(([key, bytes]) => [key, Math.round(bytes / 1048576)])),
    aisWorkerHeapMB: aisWorkerHeap === null ? null : Math.round(aisWorkerHeap / 1048576),
    debugSnapshotsMB: Math.round(debugSnapshots.memoryBytes() / 1048576),
  };
}
app.get('/debug/memory', (request, response) => {
  response.setHeader('Content-Type', 'application/json');
  response.writeHead(200);
  response.end(JSON.stringify({...memoryMegabytes(), uptimeMinutes: Math.round(process.uptime() / 60)}));
});
setInterval(() => logger.info(`Memory (MB): ${JSON.stringify(memoryMegabytes())}`), 10 * 60 * 1000).unref();

// A boat's raw positions over the last hours (src/systems/SystemVessels.js), to replay a problem.
app.get('/debug/positions/:system/:boat', (request, response) => {
  const history = getPositionHistory(request.params.system, request.params.boat);
  response.setHeader('Content-Type', 'application/json');
  response.writeHead(history ? 200 : 404);
  response.end(JSON.stringify(history || {error: 'No such system or boat'}));
});

// Each route's sailings since yesterday: which had a boat seen leaving, and why not (src/systems/SailingAudit.js).
app.get('/debug/audit', (request, response) => {
  const audit = JSON.stringify(getAudit(getCurrentEpochSeconds()), null, 2);
  response.setHeader('Content-Type', 'application/json');
  response.writeHead(200);
  response.end(audit);
});

// Endpoint for fetching route data.
app.get('/debug/ais', (request, response) => {
  if (latestAisData !== null) {
    response.setHeader('Content-Type', 'application/json');
    response.writeHead(200);
    response.end(JSON.stringify(latestAisData));
  } else {
    response.setHeader('Content-Type', 'text');
    response.writeHead(400);
    response.end(`No AIS data available.`);
  }
});

// Temporary Gen 1 device endpoint; remove with src/legacy/gen1.
app.get('/gen1/progress', gen1Progress.handler);

// Endpoint for debugging progress algorithm
app.get('/progress', (request, response) => {
  let {
    routeId,
    lat,
    long,
    direction,
  } = request.query;

  // Escape potentially harmful characters in string parameters
  routeId = validator.escape(routeId || '');
  direction = validator.escape(direction || '');

  // Validate lat, long, direction, and routeId
  if (
    !routeId || 
    !lat || 
    !long || 
    !direction || 
    !validator.isFloat(lat, { min: -90, max: 90 }) ||  // Latitude should be a float between -90 and 90
    !validator.isFloat(long, { min: -180, max: 180 }) ||  // Longitude should be a float between -180 and 180
    !validator.matches(direction, /^(WN|ES)$/)  // Ensure direction is either "WN" or "ES"
  ) {
    response.setHeader('Content-Type', 'text');
    response.writeHead(400);
    response.end(`Invalid input. routeId, direction (WN or ES), lat (position), and long (position) are required.`);
    return;
  }

  // Convert lat and long to float since they are validated as numbers
  lat = parseFloat(lat);
  long = parseFloat(long);

  let routePoints;
  let progress;
  try {
    ({ routePoints, progress } = debugProgress(routeId, direction, [lat, long]));
  } catch (error) {
    response.setHeader('Content-Type', 'text');
    response.writeHead(400);
    response.end(`Invalid route or progress parameters.`);
    return;
  }

  // Sanitize data before rendering the template
  response.render('progress', {
    routeId: validator.escape(routeId),  // Ensure it's safe before rendering
    routePoints: JSON.stringify(routePoints),  // Ensure JSON is escaped
    progress: validator.escape(progress.toString()),  // Escape progress
    direction: validator.escape(direction),  // Escape direction
  });
});

// handle requests for software updates
app.get('/api/v1/check-update', (req, res) => {
  const trackedRequest = getTrackedUpdateRequest(req);
  const clientVersion = getRequestedVersionByType(trackedRequest);
  const model = trackedRequest.hw;
  const type = trackedRequest.type;
  const ip = trackedRequest.ip;
  const cid = trackedRequest.cid;
  logger.debug(`check-update request coming from flash: ${trackedRequest.flashVersion}, spiffs: ${trackedRequest.spiffsVersion}, cid: ${cid}, model: ${model}, type: ${type}, IP: ${ip}`);

  if (!clientVersion || !model) {
    recordUpdateCheck(req, false);
    return res.status(400).send('Version and model parameters are required.');
  }

  let updateAvailable = false;
  if (type === 'spiffs' && spiffsUpdates.hasOwnProperty(model) && spiffsUpdates[model].hasOwnProperty(clientVersion)) {
    const filePath = path.join(__dirname, 'updates', spiffsUpdates[model][clientVersion]);
    logger.debug(`Checking path: ${filePath}`);

    if (fs.existsSync(filePath)) {
      updateAvailable = true;
    }
  }

  if (type === 'flash' && firmwareUpdates.hasOwnProperty(model) && firmwareUpdates[model].hasOwnProperty(clientVersion)) {
    const firmwareUpdateFile = firmwareUpdates[model][clientVersion];
    logger.info(`Flash update available for version ${model}:${clientVersion}: ${firmwareUpdateFile}`);
    const filePath = path.join(__dirname, 'updates', firmwareUpdateFile);
    logger.debug(`Checking path: ${filePath}`);

    if (fs.existsSync(filePath)) {
      updateAvailable = true;
    } 
  }

  recordUpdateCheck(req, updateAvailable);

  if (updateAvailable) {
    res.status(200).send('Update available');
  } else {
  // No Content, meaning no update available
    res.status(204).send();
  }
});

/**
 * Route for downloading the update file. Right now it just sends the file
 * without taking into account whether or not we have a spiffs update and/or
 * a firmware update.
 */
app.get('/api/v1/update', (req, res) => {
  const trackedRequest = getTrackedUpdateRequest(req);
  const clientVersion = getRequestedVersionByType(trackedRequest);
  const model = trackedRequest.hw;
  const updateType = trackedRequest.type;

  if (!clientVersion || !model) {
    return res.status(400).send('Version and model parameters are required.');
  }

  let updateFile = '';
  
  if (updateType === 'flash') {
    updateFile = firmwareUpdates[model]?.[clientVersion] || '';
  } else if (updateType === 'spiffs') {
    updateFile = spiffsUpdates[model]?.[clientVersion] || '';
  } else {
    return res.status(400).send('Type parameter is missing or incorrect.');
  }

  if (updateFile) {
    logger.info(`Update available for model and version ${model}:${clientVersion}: ${updateFile}`);
    const filePath = path.join(__dirname, 'updates', updateFile);
    logger.debug(`Checking path: ${filePath}`);

    if (fs.existsSync(filePath)) {
      res.setHeader('Content-Type', 'application/octet-stream');
      res.sendFile(filePath);
    } else {
      res.status(404).send('Update file not found.');
    }
  } else {
    res.status(204).send(); // No Content, meaning no update available
  }
});

// handle weather data requests based on the city
app.get('/api/v1/weather/:city', (req, res) => {
  let city = validator.escape(req.params.city).toLowerCase();  // Escape HTML special characters
  logger.debug(`Weather request for city: ${city}`);
  const select = db.prepare(`
    SELECT 
      saveDate,
      weatherData
    FROM WeatherData
    ORDER BY rowid DESC LIMIT 1`);
  const result = select.get();
  if (result === undefined || result.weatherData == null) {
    res.setHeader('Content-Type', 'text');
    res.writeHead(400);
    res.end(`No weather data available for city: ${city}`);
    return;
  }

  let weatherData;
  try {
    weatherData = JSON.parse(result.weatherData);
  } catch (error) {
    res.setHeader('Content-Type', 'text');
    res.writeHead(500);
    res.end(`Malformed weather payload for city: ${city}`);
    return;
  }

  if (weatherData && typeof weatherData === 'object' && weatherData.hasOwnProperty(city)) {
    res.setHeader('Content-Type', 'application/json');
    res.writeHead(200);
    res.end(JSON.stringify({
      ...weatherData[city],
      lastUpdate: result.saveDate,
      serverVersion: appVersion,
    }));
  } else {
    res.setHeader('Content-Type', 'text');
    res.writeHead(400);
    res.end(`Unknown city requested: ${city}`);
  }
});

// Last: log errors thrown by any handler above and answer 500 without a stack trace.
app.use(errorHandler(logger));

// Start Express service.
app.listen(PORT, () => {
  logger.info(`======= FTServer v${appVersion} listening on port ${PORT} =======`);
});

const fetchScheduleDataForCurrentSailingDay = () => {
  if (scheduleFetchInFlight) {
    return;
  }

  const tripDate = getSailingDayId();
  scheduleFetchInFlight = true;
  fetchScheduleData(tripDate)
      .then((scheduleData) => {
        latestScheduleData = scheduleData;
        latestScheduleTripDate = tripDate;
      })
      .catch((error) => logger.error(`WSDOT schedules are returning: ${error}`))
      .finally(() => {
        scheduleFetchInFlight = false;
      });
};

const fetchReferenceScheduleDataForRoutes = () => {
  if (referenceScheduleFetchInFlight) {
    return;
  }

  referenceScheduleFetchInFlight = true;
  const fetchedAt = Math.floor(Date.now() / 1000);
  Promise.all([
    fetchReferenceScheduleRoutes(),
    fetchScheduleCacheFlushDate(),
  ])
      .then(([schedRoutes, cacheFlushDate]) => {
        if (latestReferenceSchedules && latestReferenceScheduleCacheFlushDate === cacheFlushDate) {
          return null;
        }

        const schedRouteIds = new Set();
        for (const routeData of Object.values(routeFTData)) {
          const schedRoute = schedRoutes.find((candidate) => {
            return String(candidate.RouteID) === String(routeData.routeID) && !candidate.ContingencyOnly;
          });
          if (schedRoute) {
            schedRouteIds.add(getActiveSchedRouteId(schedRoute, fetchedAt));
          }
        }

        return Promise.all(Array.from(schedRouteIds).map((schedRouteId) => {
          return fetchReferenceSailings(schedRouteId)
              .then((sailings) => [schedRouteId, sailings]);
        })).then((routeSailings) => {
          latestReferenceSchedules = buildReferenceSchedules(
              schedRoutes,
              Object.fromEntries(routeSailings),
              cacheFlushDate,
              fetchedAt,
          );
          latestReferenceScheduleCacheFlushDate = cacheFlushDate;
          return latestReferenceSchedules;
        });
      })
      .catch((error) => logger.error(`WSDOT reference schedules are returning: ${error}`))
      .finally(() => {
        referenceScheduleFetchInFlight = false;
      });
};

const fetchTerminalBulletinDataForPorts = () => {
  if (terminalBulletinFetchInFlight) {
    return;
  }

  terminalBulletinFetchInFlight = true;
  fetchTerminalBulletinData()
      .then((terminalBulletinData) => {
        latestTerminalBulletinData = terminalBulletinData;
      })
      .catch((error) => logger.error(`WSDOT terminal bulletins are returning: ${error}`))
      .finally(() => {
        terminalBulletinFetchInFlight = false;
      });
};

const fetchScheduleAlertDataForRoutes = () => {
  if (scheduleAlertFetchInFlight) {
    return;
  }

  scheduleAlertFetchInFlight = true;
  fetchScheduleAlertData()
      .then((scheduleAlertData) => {
        latestScheduleAlertData = scheduleAlertData;
      })
      .catch((error) => logger.error(`WSDOT schedule alerts are returning: ${error}`))
      .finally(() => {
        scheduleAlertFetchInFlight = false;
      });
};

const fetchTerminalLocationDataForPorts = () => {
  if (terminalLocationFetchInFlight) {
    return;
  }

  terminalLocationFetchInFlight = true;
  fetchTerminalLocationData()
      .then((terminalLocationData) => {
        latestTerminalLocationData = terminalLocationData;
      })
      .catch((error) => logger.error(`WSDOT terminal locations are returning: ${error}`))
      .finally(() => {
        terminalLocationFetchInFlight = false;
      });
};

const fetchTerminalSailingSpaceDataForPorts = () => {
  if (terminalSailingSpaceFetchInFlight) {
    return;
  }

  terminalSailingSpaceFetchInFlight = true;
  fetchTerminalSailingSpaceData()
      .then((terminalSailingSpaceData) => {
        latestTerminalSailingSpaceData = terminalSailingSpaceData;
      })
      .catch((error) => logger.error(`WSDOT terminal sailing spaces are returning: ${error}`))
      .finally(() => {
        terminalSailingSpaceFetchInFlight = false;
      });
};


// Start the data processing loop.
const fetchAndProcessData = () => {
  const currentScheduleTripDate = getSailingDayId();
  if (latestScheduleTripDate !== currentScheduleTripDate) {
    fetchScheduleDataForCurrentSailingDay();
  }

  if (vesselFetchInFlight) {
    return;
  }
  vesselFetchInFlight = true;
  fetchVesselData()
      .then((vesselData) => {
        const receivedAt = getCurrentEpochSeconds();
        gen1Progress.update(vesselData); // Share the existing WSDOT feed.
        updateSailingAnomalies(vesselData);
        const ferryTempoData = FerryTempo.processFerryData(
            vesselData,
            latestScheduleData,
            latestScheduleAlertData,
            latestTerminalBulletinData,
            latestTerminalSailingSpaceData,
            latestTerminalLocationData,
        );
        // Other systems (src/systems) in their own pass: a failure there leaves WSF's update untouched.
        const systemVessels = mergeSystemPass(ferryTempoData, latestSnapshot?.ferryTempoData,
            getCurrentEpochSeconds(), FerryTempo.processFerryData, logger);
        const allVesselData = [...vesselData, ...systemVessels];
        notificationEvaluator.process(ferryTempoData)
            .catch((error) => logger.error(`Notification evaluation failed: ${error.message}`));
        liveActivityEvaluator.process(ferryTempoData)
            .catch((error) => logger.error(`Live Activity evaluation failed: ${error.message}`));
        routeAlertEvaluator.process(ferryTempoData)
            .catch((error) => logger.error(`Route alert evaluation failed: ${error.message}`));

        latestSnapshot = {saveDate: Math.floor(Date.now() / 1000), ferryTempoData};

        departureLog.record(vesselData, ferryTempoData, receivedAt);

        // Keep a gzipped copy for /debug (only the last debugEventLimit are kept).
        debugSnapshots.add(latestSnapshot.saveDate, JSON.stringify(allVesselData), JSON.stringify(ferryTempoData));
      })
      .catch((error) => logger.error(`WSDOT is returning: ${error}`))
      .finally(() => {
        vesselFetchInFlight = false;
      });
};

// Restore the day's sailing logs and averages from the persistent disk (STATE_DIR), and keep saving them,
// before polling starts.
startStatePersistence();

logger.info(`Fetching schedule data every ${scheduleFetchInterval / 1000} seconds.`);
fetchScheduleDataForCurrentSailingDay();
setInterval(fetchScheduleDataForCurrentSailingDay, scheduleFetchInterval);

logger.info(`Fetching reference schedule data every ${referenceScheduleFetchInterval / 1000} seconds.`);
fetchReferenceScheduleDataForRoutes();
setInterval(fetchReferenceScheduleDataForRoutes, referenceScheduleFetchInterval);

logger.info(`Fetching terminal bulletin data every ${terminalBulletinFetchInterval / 1000} seconds.`);
fetchTerminalBulletinDataForPorts();
setInterval(fetchTerminalBulletinDataForPorts, terminalBulletinFetchInterval);

logger.info(`Fetching terminal location data every ${terminalLocationFetchInterval / 1000} seconds.`);
fetchTerminalLocationDataForPorts();
setInterval(fetchTerminalLocationDataForPorts, terminalLocationFetchInterval);

logger.info(`Fetching schedule alert data every ${scheduleAlertFetchInterval / 1000} seconds.`);
fetchScheduleAlertDataForRoutes();
setInterval(fetchScheduleAlertDataForRoutes, scheduleAlertFetchInterval);

logger.info(`Fetching terminal sailing space data every ${terminalSailingSpaceFetchInterval / 1000} seconds.`);
fetchTerminalSailingSpaceDataForPorts();
setInterval(fetchTerminalSailingSpaceDataForPorts, terminalSailingSpaceFetchInterval);

if (solarEdge) {
  logger.info('Fetching solar data every 15 to 20 minutes in daylight.');
  // Shortly after startup, once the weather has brought today's sun times.
  setTimeout(() => solarEdge.poll(), 30 * 1000);
  setInterval(() => solarEdge.poll(), SOLAR_CHECK_SECONDS * 1000);
}

// Build this year's and next year's tides and sky shortly after startup, so requests find them ready.
setTimeout(() => prewarmEnvironment(logger), 3 * 60 * 1000);

// Other systems' timetables: refreshed daily from their GTFS feeds (src/systems/TimetableRefresh.js).
startTimetableRefresh(logger);
// The pages service changes came from (data/systems/ServiceChanges.js), hourly.
startSourceChecks(logger);

// King County Water Taxi positions and alert message (src/systems/KCWTFeed.js).
const kcwtFetchInterval = 10000;
let kcwtFetchInFlight = false;
let kcwtFeedFailing = false;
const fetchKCWTData = () => {
  if (kcwtFetchInFlight) {
    return;
  }
  kcwtFetchInFlight = true;
  fetchKCWTFeed()
      .then(({positions, message}) => {
        updateSystemPositions('kcwt', positions);
        updateSystemMessage('kcwt', message);
        if (kcwtFeedFailing) {
          logger.info('Water Taxi feed is back.');
        }
        kcwtFeedFailing = false;
      })
      .catch((error) => {
        // Log once per outage: it's polled every 10 seconds.
        if (!kcwtFeedFailing) {
          logger.error(`Water Taxi feed is returning: ${error}`);
        }
        kcwtFeedFailing = true;
      })
      .finally(() => {
        kcwtFetchInFlight = false;
      });
};
// King County Metro's service alerts (GTFS-realtime), for the Water Taxi routes.
const metroAlertsFetchInterval = 300000;
const kcwtAlertRoutes = {'100336': 'kcwt-ws', '100337': 'kcwt-vi'};
const fetchMetroAlerts = () => {
  fetchAlerts()
      .then((alerts) => updateFeedAlerts('kcwt', activeAlertsByRoute(alerts, kcwtAlertRoutes, getCurrentEpochSeconds())))
      .catch((error) => logger.error(`Metro alerts are returning: ${error}`));
};
fetchMetroAlerts();
setInterval(fetchMetroAlerts, metroAlertsFetchInterval);

// Kitsap Transit's ferries (src/systems/KitsapFeed.js): positions every 10 seconds, trip updates every 30, alerts
// every 5 minutes.
let kitsapFetchInFlight = false;
let kitsapFeedFailing = false;
const fetchKitsapData = () => {
  if (kitsapFetchInFlight) return;
  kitsapFetchInFlight = true;
  fetchKitsapPositions()
      .then((positions) => {
        updateSystemPositions('kf', positions);
        if (kitsapFeedFailing) logger.info('Kitsap feed is back.');
        kitsapFeedFailing = false;
      })
      .catch((error) => {
        if (!kitsapFeedFailing) logger.error(`Kitsap feed is returning: ${error}`);
        kitsapFeedFailing = true;
      })
      .finally(() => {
        kitsapFetchInFlight = false;
      });
};
fetchKitsapData();
setInterval(fetchKitsapData, 10000);
// Kitsap's trip updates every 30 seconds: the boat on each trip, predicted arrivals, cancelled trips.
let kitsapTripsFailing = false;
const fetchKitsapTrips = () => {
  fetchKitsapTripUpdates()
      .then((updates) => {
        updateTripUpdates('kf', updates, getCurrentEpochSeconds());
        if (kitsapTripsFailing) logger.info('Kitsap trip updates are back.');
        kitsapTripsFailing = false;
      })
      .catch((error) => {
        if (!kitsapTripsFailing) logger.error(`Kitsap trip updates are returning: ${error}`);
        kitsapTripsFailing = true;
      });
};
fetchKitsapTrips();
setInterval(fetchKitsapTrips, 30000);
const fetchKitsapAlerts = () => {
  fetchAlerts(KITSAP_ALERTS_URL)
      .then((alerts) => updateFeedAlerts('kf', activeAlertsByRoute(alerts, systemFeeds.kf.routes, getCurrentEpochSeconds())))
      .catch((error) => logger.error(`Kitsap alerts are returning: ${error}`));
};
fetchKitsapAlerts();
setInterval(fetchKitsapAlerts, metroAlertsFetchInterval);

// San Francisco Bay Ferry through 511 (src/systems/SF511.js), only with SF511_API_KEY: positions every 90
// seconds and alerts every 10 minutes keep within 511's default 60 requests an hour (with the daily
// timetables); SF511_POSITIONS_SECONDS sets a shorter interval once 511 raises the limit.
if (process.env.SF511_API_KEY) {
  let sf511FetchInFlight = false;
  let sf511FeedFailing = false;
  const fetchSf511Data = () => {
    if (sf511FetchInFlight) return;
    sf511FetchInFlight = true;
    fetchSf511Positions()
        .then((positions) => {
          updateSystemPositions('sfb', positions);
          if (sf511FeedFailing) logger.info('511 SF Bay Ferry feed is back.');
          sf511FeedFailing = false;
        })
        .catch((error) => {
          if (!sf511FeedFailing) logger.error(`511 SF Bay Ferry feed is returning: ${error.message}`);
          sf511FeedFailing = true;
        })
        .finally(() => {
          sf511FetchInFlight = false;
        });
  };
  fetchSf511Data();
  setInterval(fetchSf511Data, Number(process.env.SF511_POSITIONS_SECONDS || 90) * 1000);
  const fetchSf511AlertData = () => {
    fetchSf511Alerts()
        .then((alerts) => updateFeedAlerts('sfb', activeAlertsByRoute(alerts, systemFeeds.sfb.routes,
            getCurrentEpochSeconds())))
        .catch((error) => logger.error(`511 SF Bay Ferry alerts are returning: ${error.message}`));
  };
  fetchSf511AlertData();
  setInterval(fetchSf511AlertData, 600000);
} else {
  logger.info('SF511_API_KEY is not set: San Francisco Bay Ferry runs on its bundled timetable, without live boats.');
}

logger.info(`Fetching Water Taxi data every ${kcwtFetchInterval / 1000} seconds.`);
fetchKCWTData();
setInterval(fetchKCWTData, kcwtFetchInterval);

logger.info(`Fetching vessel data every ${fetchInterval / 1000} seconds.`);
fetchAndProcessData();
setInterval(fetchAndProcessData, fetchInterval);

// setup the AIS WebWorker to handle the AIS data
const ais_key = `${process.env.AIS_API_KEY}`;

// Verify that the API Key is defined before starting up.
if ((ais_key == undefined) || (ais_key == 'undefined') || (ais_key == null)) {
    logger.error('AIS API key is not defined. Not starting the AIS stream capture.');
} else {
  // The worker connects to aisstream.io and reconnects on its own. If it crashes, log it and start a new
  // one: an unhandled worker 'error' would otherwise take the whole server down (and with it the day's
  // in-memory history).
  const AIS_WORKER_RESTART_DELAY_MS = 30 * 1000;
  const startAISWorker = () => {
    const worker = new Worker(join(__dirname, 'AISWorker.js'));

    // Send the command to connect with the API key
    worker.postMessage({ command: "connect", apiKey: ais_key });

    // Handle messages from the worker
    worker.on('message', (message) => {
      if (message.type === "vesselData") {
        const aisData = message.data;
        latestAisData = aisData;
        if (latestSnapshot === null) {
          logger.warn('Cold start: no AppData available yet to compare AIS assignments.');
          return;
        }
        // check to see if we need to update AIS data with WSDOT assignments (WSF routes: the worker's)
        const wsfFerryTempoData = Object.fromEntries(Object.entries(latestSnapshot.ferryTempoData)
            .filter(([routeId]) => isWsfRoute(routeId)));
        const boatAssignments = compareAISData(wsfFerryTempoData, aisData);
        if (boatAssignments && Object.keys(boatAssignments).length > 0) {
          // update the worker with the new boat assignments
          worker.postMessage({ command: "update", boatData: boatAssignments });
        }
      }

      if (message.type === "systemPosition") {
        updateSystemPositions(message.systemId, [message.data]);
      }

      if (message.type === "memory") {
        aisWorkerHeap = message.heap;
      }

      if (message.type === "disconnected") {
        logger.info("WebSocket connection closed");
      }

      if (message.type === "error") {
        logger.error("Error received from WebSocket:", message.error);
      }
    });

    worker.on('error', (error) => {
      logger.error(`AIS worker failed: ${error?.stack || error}`);
    });

    worker.on('exit', (code) => {
      logger.error(`AIS worker exited (code ${code}); restarting in ${AIS_WORKER_RESTART_DELAY_MS / 1000} seconds.`);
      setTimeout(startAISWorker, AIS_WORKER_RESTART_DELAY_MS);
    });
  };
  startAISWorker();
}


// Retrieve the Open Weather API key. Unlike the WSDOT key, we continue but do not pull that data.
const weatherKey = `${process.env.OPENWEATHER_KEY}`;
if ((weatherKey == undefined) || (weatherKey == 'undefined') || (weatherKey == null)) {
  logger.error('OPEN WEATHER API key is not defined. Make sure you have OPENWEATHER_KEY defined in your .env file.');
} else {
  // Start the data processing loop for weather data, which runs every 5 minutes.
  const fetchWeatherData = () => {
    getOpenWeatherData()
        .then((openWeather) => {
          const freshData = processOpenWeatherData(openWeather);
          if (Object.keys(freshData).length === 0) {
            throw new Error('no city could be updated');
          }
          // A city that failed this time keeps its last weather. Its own "timestamp" shows how old that is.
          const previous = db.prepare('SELECT weatherData FROM WeatherData ORDER BY rowid DESC LIMIT 1').get();
          const weatherData = {...(previous ? JSON.parse(previous.weatherData) : {}), ...freshData};
          const insert = db.prepare(`
            INSERT INTO WeatherData (
              saveDate,
              openWeather,
              weatherData
            ) VALUES (
              unixepoch(),
              json(?),
              json(?)
            )
          `);
          insert.run(JSON.stringify(openWeather), JSON.stringify(weatherData));

          // Purge any data beyond the expiration limit.
          db.exec(`
              DELETE from WeatherData
              WHERE saveDate <= unixepoch('now', '-60 minutes')
          `);
        })
        .catch((error) => {
          logger.error(`Weather data fetch error: ${error}`)
          logger.error(`${error.stack}`)
      });
  };

  logger.info(`Fetching weather data every 10 minutes.`); // 10 min is the update frequency from OpenWeather
  fetchWeatherData();
  setInterval(fetchWeatherData, 600000);
}
