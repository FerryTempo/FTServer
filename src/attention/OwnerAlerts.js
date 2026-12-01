/**
 * Sends what needs attention (AttentionItems.js) to the owner's phone: the one registered for Sailing Pings
 * with the device ID in OWNER_DEVICE_ID (a private Render setting; no request can set it). Each item alerts
 * once, and a dated one again in its last days. New ones go as one notification, in the owner's daytime.
 * What was sent is kept with the notification subscriptions, until the item has been gone for a day.
 */
import {localParts} from '../systems/SystemTimetable.js';
import {OWNER_TIME_ZONE} from './AttentionItems.js';

const DAY_START_SECONDS = 8 * 60 * 60;
const DAY_END_SECONDS = 21 * 60 * 60;
const FORGET_SECONDS = 24 * 60 * 60;
const MAX_LINES = 6;

const alertKey = (item) => item.soon ? `${item.key}|soon` : item.key;

class OwnerAlerts {
  /**
   * @param {object} store - The NotificationStore.
   * @param {object} pushClient - Sends notifications (PushClients).
   * @param {object} logger - Logger.
   * @param {string} deviceId - The owner's phone.
   */
  constructor(store, pushClient, logger, deviceId = process.env.OWNER_DEVICE_ID) {
    this.store = store;
    this.pushClient = pushClient;
    this.logger = logger;
    this.deviceId = deviceId?.trim();
    this.store.db.exec(`
      CREATE TABLE IF NOT EXISTS OwnerAlerts (
        alertKey TEXT PRIMARY KEY,
        seenAt INTEGER NOT NULL
      );
    `);
  }

  /** The phone's push registration, or undefined. */
  phone() {
    return this.deviceId && this.store.getPushToken(this.deviceId);
  }

  /** For the home page: whether alerts reach a phone. */
  status() {
    if (!this.deviceId) return 'off (OWNER_DEVICE_ID isn\'t set)';
    return this.phone() ? 'set up' : 'off (the owner\'s phone isn\'t registered for Sailing Pings)';
  }

  /**
   * Send the items not sent yet. Any that can't be sent are tried again next time.
   * @param {Array<object>} items - From getAttentionItems.
   * @param {number} now - Epoch seconds.
   * @return {Promise<boolean>} Whether a notification was sent.
   */
  async check(items, now) {
    const {db} = this.store;
    const touch = db.prepare('UPDATE OwnerAlerts SET seenAt = ? WHERE alertKey = ?');
    const unsent = items.filter((item) => touch.run(now, alertKey(item)).changes === 0);
    db.prepare('DELETE FROM OwnerAlerts WHERE seenAt < ?').run(now - FORGET_SECONDS);

    const {seconds} = localParts(now, OWNER_TIME_ZONE);
    const phone = this.phone();
    if (!unsent.length || !phone || seconds < DAY_START_SECONDS || seconds >= DAY_END_SECONDS) return false;

    const lines = unsent.slice(0, MAX_LINES).map((item) => item.text);
    if (unsent.length > MAX_LINES) lines.push(`And ${unsent.length - MAX_LINES} more on the server's home page`);
    const result = await this.pushClient.sendNotification(phone.token, {
      title: 'FerryTempo server: needs attention',
      body: lines.join('\n'),
      triggerKey: 'attention',
    }, {platform: phone.platform, environment: phone.environment});
    if (result?.invalidToken) {
      this.store.markTokenDisabled(this.deviceId);
      this.logger?.warn(`Owner alerts: the phone's push token is no longer valid (${result.reason}).`);
    }
    if (!result?.sent) return false;
    const record = db.prepare('INSERT OR REPLACE INTO OwnerAlerts (alertKey, seenAt) VALUES (?, ?)');
    for (const item of unsent) record.run(alertKey(item), now);
    this.logger?.info(`Owner alerts: sent ${unsent.length}.`);
    return true;
  }
}

export default OwnerAlerts;
