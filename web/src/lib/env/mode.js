// Mode resolution, manual override, and the detection result store (TPT Solutions, MIT OR Apache-2.0).

export const OVERRIDE_KEY = 'tpt.modeOverride';
export const LAN_HOSTS_KEY = 'tpt.lanHosts';
export const OVERRIDE_VALUES = ['auto', 'hub', 'p2p'];

/**
 * Combine the detection result with the user's override.
 * `hub` and `p2p` force the mode; `auto` (or anything unrecognised) uses detection.
 *
 * @param {{ mode: 'hub'|'p2p', endpoint: string|null }} detection
 * @param {string|null|undefined} override
 * @returns {{ mode: 'hub'|'p2p', endpoint: string|null, source: 'override'|'detected' }}
 */
export function resolveMode(detection, override) {
  if (override === 'hub') {
    return { mode: 'hub', endpoint: detection.endpoint, source: 'override' };
  }
  if (override === 'p2p') {
    return { mode: 'p2p', endpoint: null, source: 'override' };
  }
  return { mode: detection.mode, endpoint: detection.endpoint, source: 'detected' };
}

/**
 * Read the stored override. Unknown values fall back to 'auto'.
 * @param {Storage|null} storage
 * @returns {'auto'|'hub'|'p2p'}
 */
export function readOverride(storage = globalThis.localStorage) {
  const value = storage?.getItem(OVERRIDE_KEY);
  return OVERRIDE_VALUES.includes(value) ? value : 'auto';
}

/**
 * Store the override. Setting 'auto' removes the key.
 * @param {'auto'|'hub'|'p2p'} value
 * @param {Storage|null} storage
 */
export function writeOverride(value, storage = globalThis.localStorage) {
  if (!OVERRIDE_VALUES.includes(value)) {
    throw new Error(`Unknown mode override: ${value}`);
  }
  if (value === 'auto') {
    storage?.removeItem(OVERRIDE_KEY);
  } else {
    storage?.setItem(OVERRIDE_KEY, value);
  }
}

/**
 * Parse the comma-separated LAN host list stored by the settings screen.
 * Each entry becomes a ws:// URL on port 9911 at /ws, unless it already has a scheme.
 *
 * @param {string|null|undefined} raw e.g. "homeassistant.local, 192.168.1.20"
 * @param {number} [port]
 * @returns {string[]}
 */
export function parseLanHosts(raw, port = 9911) {
  if (!raw) return [];
  return raw
    .split(',')
    .map((h) => h.trim())
    .filter(Boolean)
    .map((h) => (h.includes('://') ? h : `ws://${h}:${port}/ws`));
}

/**
 * A minimal subscribable store, with a Svelte-style store contract
 * (`subscribe(fn)` returns an unsubscribe function).
 *
 * @template T
 * @param {T} initial
 */
export function createStore(initial) {
  let value = initial;
  const subscribers = new Set();
  return {
    subscribe(fn) {
      subscribers.add(fn);
      fn(value);
      return () => subscribers.delete(fn);
    },
    set(next) {
      value = next;
      for (const fn of subscribers) fn(value);
    },
    get() {
      return value;
    },
  };
}
