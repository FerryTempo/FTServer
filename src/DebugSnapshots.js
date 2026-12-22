/**
 * DebugSnapshots.js
 * =================
 * The last few processed snapshots, for /debug and /export, kept gzipped in memory.
 *
 * A snapshot (the raw vessel feeds plus the processed FerryTempo data of every system) is about a
 * megabyte of JSON. Holding 120 of them as text, then parsing and pretty-printing all of them in one
 * /debug request, pushed the server past Render's memory limit and restarted it (19 December 2026).
 * Gzipped they are roughly a tenth of the size, and no request ever handles more than one at a time:
 * /debug lists them, and each one is served on its own, still gzipped when the client accepts it.
 */
import zlib from 'zlib';
import { promisify } from 'util';

const gzip = promisify(zlib.gzip);

export const DEFAULT_SNAPSHOT_LIMIT = 120;
export const SNAPSHOT_PARTS = ['vessels', 'ferrytempo'];

export default class DebugSnapshots {
  /**
   * @param {object} options
   * @param {number} options.limit - How many snapshots to keep (oldest are dropped first).
   */
  constructor({ limit = DEFAULT_SNAPSHOT_LIMIT } = {}) {
    this.limit = limit;
    this.snapshots = [];
    this.nextId = 1;
  }

  /**
   * Compress and keep a snapshot. Never throws: a debug copy must not break the polling loop.
   * @param {number} saveDate - Epoch seconds.
   * @param {string} vesselJson - The raw vessel feeds, as JSON text.
   * @param {string} ferryTempoJson - The processed route data, as JSON text.
   * @return {Promise<object|null>} The stored snapshot's summary, or null if it couldn't be stored.
   */
  async add(saveDate, vesselJson, ferryTempoJson) {
    try {
      const [vessels, ferrytempo] = await Promise.all([gzip(vesselJson), gzip(ferryTempoJson)]);
      const snapshot = {
        id: this.nextId++,
        saveDate,
        parts: {
          vessels: { gzipped: vessels, bytes: Buffer.byteLength(vesselJson) },
          ferrytempo: { gzipped: ferrytempo, bytes: Buffer.byteLength(ferryTempoJson) },
        },
      };
      this.snapshots.unshift(snapshot);
      if (this.snapshots.length > this.limit) {
        this.snapshots.length = this.limit;
      }
      return summarize(snapshot);
    } catch (error) {
      return null;
    }
  }

  /** @return {object[]} Each snapshot's id, time and sizes, newest first. No snapshot data. */
  list() {
    return this.snapshots.map(summarize);
  }

  /**
   * @param {number} id - A snapshot id from list().
   * @param {string} part - 'vessels' or 'ferrytempo'.
   * @return {{saveDate: number, gzipped: Buffer, bytes: number}|null} The part, still gzipped.
   */
  get(id, part) {
    if (!SNAPSHOT_PARTS.includes(part)) {
      return null;
    }
    const snapshot = this.snapshots.find((candidate) => candidate.id === id);
    return snapshot ? { saveDate: snapshot.saveDate, ...snapshot.parts[part] } : null;
  }

  /** @return {object[]} The stored snapshots, newest first, for streaming one at a time. */
  all() {
    return [...this.snapshots];
  }

  /** @return {number} Bytes held in memory, compressed. */
  memoryBytes() {
    return this.snapshots.reduce((total, snapshot) => total +
      snapshot.parts.vessels.gzipped.length + snapshot.parts.ferrytempo.gzipped.length, 0);
  }
}

function summarize(snapshot) {
  return {
    id: snapshot.id,
    saveDate: snapshot.saveDate,
    vesselBytes: snapshot.parts.vessels.bytes,
    ferryTempoBytes: snapshot.parts.ferrytempo.bytes,
    gzippedBytes: snapshot.parts.vessels.gzipped.length + snapshot.parts.ferrytempo.gzipped.length,
  };
}

/**
 * Send one gzipped part as JSON: as-is to a client that accepts gzip, inflated otherwise.
 * @param {object} request - Express request.
 * @param {object} response - Express response.
 * @param {Buffer} gzipped - The gzipped JSON.
 */
export function sendGzippedJson(request, response, gzipped) {
  response.setHeader('Content-Type', 'application/json');
  response.setHeader('Vary', 'Accept-Encoding');
  if (/\bgzip\b/.test(request.headers['accept-encoding'] || '')) {
    response.setHeader('Content-Encoding', 'gzip');
    response.end(gzipped);
  } else {
    response.end(zlib.gunzipSync(gzipped));
  }
}
