// AISWorker.js
// WebSocket endpoint for AIS Stream
import Logger from './Logger.js';
import { parentPort } from 'worker_threads';
import WebSocket from 'ws'; // Using ES module syntax
import { getBoundingBoxes, getBoatMMSIList, handleShipProgress, getFTData, updateAISData } from './RouteUtilities.js';
import { systemFleets } from '../data/systems/SystemFleets.js';
import { systemRoutes } from '../data/systems/SystemRoutes.js';
import { CLASS_B_TYPES, trialBoats, trialReport } from './systems/AisTrial.js';

// Boats of other systems (src/systems): their positions go to the main thread as they come, not through
// the WSF route assignment.
const systemByMMSI = new Map(Object.entries(systemFleets)
    .flatMap(([systemId, fleet]) => fleet.filter((boat) => boat.mmsi).map((boat) => [String(boat.mmsi), systemId])));

/** A box around each other-system route, as getBoundingBoxes makes for WSF's. */
function getSystemBoundingBoxes() {
    return Object.values(systemRoutes).map((route) => {
        const lats = route.path.map((point) => point[0]);
        const lons = route.path.map((point) => point[1]);
        return [[Math.min(...lats) - 0.01, Math.min(...lons) - 0.01], [Math.max(...lats) + 0.01, Math.max(...lons) + 0.01]];
    });
}

/** Forward an other-system boat's position report. True when the message was one. */
function handleSystemPosition(aisMessage) {
    const mmsi = String(aisMessage?.MetaData?.MMSI ?? '');
    const systemId = systemByMMSI.get(mmsi);
    const report = aisMessage?.Message?.PositionReport;
    if (!systemId) return false;
    if (!report) return true;
    // AIS: TrueHeading 511 means not available; use the course over ground instead.
    const heading = report.TrueHeading !== undefined && report.TrueHeading !== 511 ? report.TrueHeading : report.Cog;
    const time = Date.parse(String(aisMessage.MetaData.time_utc || '').replace(' +0000 UTC', 'Z').replace(' ', 'T'));
    parentPort.postMessage({ type: "systemPosition", systemId, data: {
        mmsi,
        lat: report.Latitude,
        lon: report.Longitude,
        speed: report.Sog,
        heading,
        time: Number.isFinite(time) ? Math.floor(time / 1000) : Math.floor(Date.now() / 1000),
        source: 'ais',
    }});
    return true;
}

const ASI_URL = "wss://stream.aisstream.io/v0/stream"; // WebSocket endpoint for AIS Stream
let aisSocket = null;
let reconnectTimer = null;
let activityInterval = null;
let updateInterval = null;
let savedApiKey = null;
let manualDisconnect = false;
let reconnectDelay = 10 * 1000;
const logger = new Logger();
let latestActivityTime = new Date();

// Handle messages from the main thread
parentPort.on('message', (data) => {
    const { command, apiKey, boatData } = data;

    if (command === "connect") {
        savedApiKey = apiKey;
        manualDisconnect = false;
        if (!activityInterval) {
            activityInterval = setInterval(checkForActivity, 60 * 1000);
        }
        if (!updateInterval) {
            updateInterval = setInterval(updateParent, 60 * 1000);
        }
        connectToAis(apiKey);
    }

    if (command === "disconnect") {
        manualDisconnect = true;
        if (reconnectTimer) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
        }
        if (aisSocket) {
            aisSocket.close();
        }
        if (activityInterval) {
            clearInterval(activityInterval);
            activityInterval = null;
        }
        if (updateInterval) {
            clearInterval(updateInterval);
            updateInterval = null;
        }
    }

    if (command === "update") {
        logger.info("Received update command from main thread: " + JSON.stringify(boatData));
        updateAISData(boatData);
    }
});

/**
 * Opens a WebSocket with aisstream.io
 */
function connectToAis(apiKey) {
    const key = apiKey || savedApiKey;
    if (!key) {
        logger.error('AIS worker has no API key, cannot connect.');
        return;
    }
    if (manualDisconnect) {
        logger.debug('AIS worker is manually disconnected; skipping reconnect.');
        return;
    }

    latestActivityTime = new Date();
    if (aisSocket != null) {
        if (aisSocket.readyState === WebSocket.OPEN || aisSocket.readyState === WebSocket.CONNECTING) {
            return;
        }
        if (aisSocket.readyState === WebSocket.CLOSING) {
            return;
        }
        aisSocket = null;
    }

    aisSocket = new WebSocket(ASI_URL);

    //  When the socket to aisstream.io opens, subscribe for messages.
    //  When it closes, wait 10 seconds then re-connect.
    //  Ignore errors, the 'close' signal is also issued.
    aisSocket.onopen = () => {
        reconnectDelay = 10 * 1000;
        if (reconnectTimer) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
        }
        latestActivityTime = new Date();
        subscribe(key);
    };
    aisSocket.onclose = () => {
        const wasManual = manualDisconnect;
        aisSocket = null;
        if (wasManual) {
            logger.info('AIS socket closed due to manual disconnect.');
            return;
        }
        logger.error(`Connection to aisstream.io closed, attempting reconnect in ${reconnectDelay / 1000} seconds...`);
        if (reconnectTimer) {
            clearTimeout(reconnectTimer);
        }
        reconnectTimer = setTimeout(() => connectToAis(), reconnectDelay);
        reconnectDelay = Math.min(reconnectDelay * 2, 300 * 1000);
    };
    aisSocket.onerror = (error) => {
        logger.error('Error connecting to aisstream.io:', error);
        if (aisSocket && aisSocket.readyState === WebSocket.OPEN) {
            aisSocket.close();
        }
    };
    aisSocket.onmessage = (event) => {
        aisMessageHandler(event.data);
    };
};

/**
 * Sends a subscription message to aisstream.io, asking
 * them to start sending us PositionReport data.
 */
function subscribe(apiKey) {
    if (!aisSocket || aisSocket.readyState !== WebSocket.OPEN) {
        logger.error('Cannot subscribe: AIS socket is not open.');
        return;
    }
    let subscriptionMessage = {
        Apikey: apiKey,
        BoundingBoxes: [...getBoundingBoxes(), ...getSystemBoundingBoxes()],
        FiltersShipMMSI: [...getBoatMMSIList(), ...systemByMMSI.keys(), ...trialBoats.map((boat) => boat.mmsi)],
        // Class A only: asking for Class B too (2026-12-01) ran the server out of memory, likely by bringing
        // every small boat in the boxes.
        FilterMessageTypes: ["PositionReport"]
    };
    //logger.debug("Sending subscription message: " + JSON.stringify(subscriptionMessage));
    aisSocket.send(JSON.stringify(subscriptionMessage));
};

/**
 * Receives updates from aisstream.io
 */
function aisMessageHandler(message) {
    latestActivityTime = new Date(); // Note that the connection is alive
    try {
        const aisMessage = JSON.parse(message);
        const trial = trialReport(aisMessage);
        if (trial) {
            parentPort.postMessage({ type: "aisTrial", data: trial });
            return;
        }
        if (CLASS_B_TYPES.some((type) => aisMessage?.Message?.[type])) {
            return; // Only trial boats' are used.
        }
        if (handleSystemPosition(aisMessage)) {
            return;
        }
        handleShipProgress(aisMessage);
    } catch (error) {
        logger.error('Failed to parse AIS message or handle ship progress:', error);
    }
};

/**
 * Checks if we are (still) getting updates from aisstream.io
 *
 * If we have had no interaction with aisserver.io for a long
 * time, attempts to reconnect.
 */
function checkForActivity() {
    const maxIdleTime = 5 * 60 * 1000;  // 5 minutes
    const now = new Date();

    if (now - latestActivityTime > maxIdleTime) {
        latestActivityTime = now;
        connectToAis();
    }
};

/**
 * Sends a message to the main thread on a periodic basis
 * 
 */
function updateParent() {
    const data = getFTData();
    parentPort.postMessage({ type: "vesselData", data: data });
}
