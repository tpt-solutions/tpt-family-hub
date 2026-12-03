// Storage quota and eviction detection (TPT Solutions, MIT OR Apache-2.0).
//
// iOS Safari can evict script-written storage under pressure, and it may not
// grant persistence at all. The app shows a warning when usage is high, when
// persistence is not granted, or when data that was written before is gone.

/** Usage ratio at which the UI starts warning. */
export const DEFAULT_WARN_RATIO = 0.8;

/**
 * @typedef {Object} StorageStatus
 * @property {boolean} supported        StorageManager with estimate() exists.
 * @property {number|null} usage        Bytes used by this origin.
 * @property {number|null} quota        Bytes available to this origin.
 * @property {number|null} ratio        usage / quota, or null when unknown.
 * @property {boolean|null} persisted   Whether the browser granted persistent storage.
 * @property {string[]} warnings        Any of: 'quota-high', 'not-persistent', 'unsupported'.
 */

/**
 * Read the current storage state. Never throws: unsupported browsers return
 * `supported: false` with an 'unsupported' warning.
 *
 * @param {{ storage?: StorageManager, warnRatio?: number }} [options]
 * @returns {Promise<StorageStatus>}
 */
export async function getStorageStatus({
  storage = globalThis.navigator?.storage,
  warnRatio = DEFAULT_WARN_RATIO,
} = {}) {
  if (!storage || typeof storage.estimate !== 'function') {
    return {
      supported: false,
      usage: null,
      quota: null,
      ratio: null,
      persisted: null,
      warnings: ['unsupported'],
    };
  }
  const estimate = await storage.estimate();
  const usage = estimate.usage ?? null;
  const quota = estimate.quota ?? null;
  const ratio = usage !== null && quota ? usage / quota : null;
  let persisted = null;
  if (typeof storage.persisted === 'function') {
    try {
      persisted = await storage.persisted();
    } catch {
      persisted = null;
    }
  }
  const warnings = [];
  if (ratio !== null && ratio >= warnRatio) warnings.push('quota-high');
  if (persisted === false) warnings.push('not-persistent');
  return { supported: true, usage, quota, ratio, persisted, warnings };
}

/**
 * Ask the browser to make our storage persistent (not evictable under
 * pressure). Browsers may decline silently; the result says what happened.
 *
 * @param {StorageManager} [storage]
 * @returns {Promise<boolean>}
 */
export async function requestPersistence(storage = globalThis.navigator?.storage) {
  if (!storage || typeof storage.persist !== 'function') return false;
  try {
    return await storage.persist();
  } catch {
    return false;
  }
}

/**
 * Decide whether data was evicted. The app sets `flag` in localStorage after a
 * successful write and writes a `installed` record into the meta store on the
 * same transaction. If the flag is set and the record is gone, the browser
 * removed our storage.
 *
 * Kept pure so the decision can be tested without a browser.
 *
 * @param {{ flagSet: boolean, installedRecordPresent: boolean }} input
 * @returns {{ evicted: boolean }}
 */
export function evaluateEviction({ flagSet, installedRecordPresent }) {
  return { evicted: Boolean(flagSet) && !installedRecordPresent };
}
