/**
 * The last good answer from a source, so it's asked no more often than it updates and a short outage goes unnoticed.
 */
export default class SourceCache {
  /**
   * @param {number} refreshSeconds - Ask again after this long. A loader can return its own `freshUntil` instead.
   * @param {number} keepSeconds - Use the last good answer for this long while the source fails.
   */
  constructor(refreshSeconds, keepSeconds) {
    this.refreshSeconds = refreshSeconds;
    this.keepSeconds = keepSeconds;
    this.entries = new Map();
  }

  /**
   * @param {string} key - What is asked for.
   * @param {Function} load - async (previousEntry) => {value, freshUntil?}. Its other fields are kept with the entry.
   * @param {number} now - Epoch seconds.
   * @return {Promise<*>} The value. Throws the source's error without a recent enough one.
   */
  async get(key, load, now) {
    const previous = this.entries.get(key);
    if (previous && now < previous.freshUntil) return previous.value;
    try {
      const loaded = await load(previous);
      this.entries.set(key, {freshUntil: now + this.refreshSeconds, ...loaded, loadedAt: now});
      return loaded.value;
    } catch (error) {
      if (previous && now - previous.loadedAt < this.keepSeconds) return previous.value;
      throw error;
    }
  }
}
