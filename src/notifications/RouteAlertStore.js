/**
 * Route alerts (the app's opt-in ROUTE Alerts toggle), kept in the notification database: the routes each
 * device wants alerts for, the alerts already seen, and the pushes still to send.
 */
class RouteAlertStore {
  constructor(db) {
    this.db = db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS RouteAlertSubscriptions (
        deviceId TEXT NOT NULL,
        routeId TEXT NOT NULL,
        updatedAt INTEGER NOT NULL,
        PRIMARY KEY (deviceId, routeId)
      );

      CREATE INDEX IF NOT EXISTS idx_route_alert_subscriptions_route ON RouteAlertSubscriptions(routeId);

      CREATE TABLE IF NOT EXISTS SeenRouteAlerts (
        routeId TEXT NOT NULL,
        alertKey TEXT NOT NULL,
        lastSeenAt INTEGER NOT NULL,
        PRIMARY KEY (routeId, alertKey)
      );

      CREATE TABLE IF NOT EXISTS PendingRouteAlerts (
        deviceId TEXT NOT NULL,
        alertKey TEXT NOT NULL,
        payload TEXT NOT NULL,
        createdAt INTEGER NOT NULL,
        nextAttemptAt INTEGER NOT NULL,
        PRIMARY KEY (deviceId, alertKey)
      );
    `);
  }

  /** Replaces the device's routes; an empty list turns route alerts off. */
  setRoutes(deviceId, routeIds, now = Math.floor(Date.now() / 1000)) {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM RouteAlertSubscriptions WHERE deviceId = ?').run(deviceId);
      const insert = this.db.prepare(`
        INSERT OR IGNORE INTO RouteAlertSubscriptions (deviceId, routeId, updatedAt) VALUES (?, ?, ?)
      `);
      for (const routeId of routeIds) {
        insert.run(deviceId, routeId, now);
      }
      if (routeIds.length === 0) {
        this.db.prepare('DELETE FROM PendingRouteAlerts WHERE deviceId = ?').run(deviceId);
      }
    })();
  }

  getRoutes(deviceId) {
    return this.db.prepare('SELECT routeId FROM RouteAlertSubscriptions WHERE deviceId = ? ORDER BY routeId')
        .all(deviceId).map((row) => row.routeId);
  }

  countDevices() {
    return this.db.prepare('SELECT COUNT(DISTINCT deviceId) AS count FROM RouteAlertSubscriptions').get().count;
  }

  /**
   * Records the route-only alerts showing now, and queues a push of each new one to its route's devices.
   * Together in one transaction, so a restart neither loses nor repeats one. A device gets an alert once,
   * however many of its routes show it.
   * @param {Array<object>} alerts - {routeId, alertKey, payload}.
   * @param {number} now - Epoch seconds.
   * @param {number} refreshSeconds - How old lastSeenAt gets before it's written again.
   * @return {number} Pushes queued.
   */
  recordAlerts(alerts, now, refreshSeconds) {
    const find = this.db.prepare('SELECT lastSeenAt FROM SeenRouteAlerts WHERE routeId = ? AND alertKey = ?');
    const see = this.db.prepare(`
      INSERT INTO SeenRouteAlerts (routeId, alertKey, lastSeenAt) VALUES (?, ?, ?)
      ON CONFLICT(routeId, alertKey) DO UPDATE SET lastSeenAt = excluded.lastSeenAt
    `);
    const queue = this.db.prepare(`
      INSERT OR IGNORE INTO PendingRouteAlerts (deviceId, alertKey, payload, createdAt, nextAttemptAt)
      SELECT deviceId, @alertKey, @payload, @now, @now FROM RouteAlertSubscriptions WHERE routeId = @routeId
    `);
    return this.db.transaction(() => {
      let queued = 0;
      for (const { routeId, alertKey, payload } of alerts) {
        const seen = find.get(routeId, alertKey);
        if (!seen) {
          queued += queue.run({ routeId, alertKey, payload: JSON.stringify(payload), now }).changes;
        }
        if (!seen || now - seen.lastSeenAt >= refreshSeconds) {
          see.run(routeId, alertKey, now);
        }
      }
      return queued;
    })();
  }

  /** Pushes due now, with each device's token (null when it has no working one). */
  getDuePushes(now, limit) {
    return this.db.prepare(`
      SELECT pending.*, tokens.token, tokens.platform, tokens.environment
      FROM PendingRouteAlerts pending
      LEFT JOIN PushTokens tokens ON tokens.deviceId = pending.deviceId AND tokens.disabled = 0
      WHERE pending.nextAttemptAt <= ?
      ORDER BY pending.createdAt
      LIMIT ?
    `).all(now, limit);
  }

  removePush(deviceId, alertKey) {
    this.db.prepare('DELETE FROM PendingRouteAlerts WHERE deviceId = ? AND alertKey = ?').run(deviceId, alertKey);
  }

  postponePush(deviceId, alertKey, nextAttemptAt) {
    this.db.prepare('UPDATE PendingRouteAlerts SET nextAttemptAt = ? WHERE deviceId = ? AND alertKey = ?')
        .run(nextAttemptAt, deviceId, alertKey);
  }

  /** Removes alerts gone for a while (one coming back later is new), and routes of devices long without a token. */
  prune(limits, now = Math.floor(Date.now() / 1000)) {
    return this.db.transaction(() => ({
      seenRouteAlerts: this.db.prepare('DELETE FROM SeenRouteAlerts WHERE lastSeenAt < ?')
          .run(now - limits.seenRouteAlertRetentionSeconds).changes,
      routeAlertSubscriptions: this.db.prepare(`
        DELETE FROM RouteAlertSubscriptions
        WHERE updatedAt < ? AND deviceId NOT IN (SELECT deviceId FROM PushTokens)
      `).run(now - limits.disabledTokenRetentionSeconds).changes,
    }))();
  }
}

export default RouteAlertStore;
