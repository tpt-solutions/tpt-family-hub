// Presence: who is on which screen, sent ephemerally alongside document updates (TPT Solutions, MIT OR Apache-2.0).
// Presence is never written to the Yjs document and never stored. Transports carry it as a framed payload:
// the first byte says what the rest is (FRAME_DOC for a Yjs update, FRAME_PRESENCE for presence JSON,
// FRAME_STATE for a Yjs state vector, which asks the other side for the updates it lacks: see delta.js).

export const FRAME_DOC = 0;
export const FRAME_PRESENCE = 1;
export const FRAME_STATE = 2;
export const FRAME_TRANSFER = 3; // Photo transfer JSON (web/src/lib/album/exchange.js). Never written to the document.
export const BROADCAST_MIN_MS = 2000;
export const HEARTBEAT_MS = 5000;
export const STALE_MS = 15000;

const VIEW_LABELS = {
  chat: 'Chat',
  lists: 'Lists',
  calendar: 'Calendar',
  vault: 'Vault',
  album: 'Album',
};

const KINDS = new Set([FRAME_DOC, FRAME_PRESENCE, FRAME_STATE, FRAME_TRANSFER]);

/** Prefix a body with its frame kind byte. */
export function frame(kind, body) {
  if (!KINDS.has(kind)) throw new Error(`unknown frame kind ${kind}`);
  const out = new Uint8Array(body.length + 1);
  out[0] = kind;
  out.set(body, 1);
  return out;
}

/** Split a framed payload into its kind and body. Throws on empty or unknown frames. */
export function unframe(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 1) throw new Error('empty frame');
  const kind = bytes[0];
  if (!KINDS.has(kind)) throw new Error(`unknown frame kind ${kind}`);
  return { kind, body: bytes.subarray(1) };
}

/** A presence message as a framed payload. */
export function encodePresence(msg) {
  return frame(FRAME_PRESENCE, new TextEncoder().encode(JSON.stringify(msg)));
}

/** The presence message in a frame body. Returns null when the JSON is not a presence message. */
export function decodePresence(body) {
  let obj;
  try {
    obj = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object' || typeof obj.deviceId !== 'string' || typeof obj.at !== 'number') return null;
  return obj;
}

/**
 * A sentence for the UI. "Mum is on Lists, checking Milk".
 * @param {{ name?: string, view?: string|null, itemText?: string|null }} peer
 */
export function presenceLabel(peer) {
  const who = peer?.name?.trim() || 'A family member';
  const screen = VIEW_LABELS[peer?.view] ?? null;
  if (!screen) return `${who} is in the app`;
  const item = peer.itemText?.trim();
  return item ? `${who} is on ${screen}, checking ${item}` : `${who} is on ${screen}`;
}

/**
 * Holds this device's presence and the peers' presence. Sends are rate limited (at most one every
 * BROADCAST_MIN_MS, with a heartbeat), and a peer that has been silent for STALE_MS is dropped.
 * Transports register a sink with addSink(); each sink receives a presence message object.
 */
export class PresenceStore {
  constructor({
    deviceId,
    name = '',
    now = Date.now,
    // Wrapped, not passed as setTimeout itself: browsers reject timer functions called as methods.
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = (id) => clearTimeout(id),
    minIntervalMs = BROADCAST_MIN_MS,
    heartbeatMs = HEARTBEAT_MS,
    staleMs = STALE_MS,
  }) {
    this.deviceId = deviceId;
    this.now = now;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.minIntervalMs = minIntervalMs;
    this.heartbeatMs = heartbeatMs;
    this.staleMs = staleMs;
    this.local = { deviceId, name, view: null, listId: null, itemId: null, itemText: null };
    this.sinks = new Set();
    this.peerMap = new Map();
    this.listeners = new Set();
    this.lastSent = -Infinity;
    this.sendTimer = null;
    this.heartbeatTimer = null;
  }

  /** Change what this device shows. Sends soon, at most once per minIntervalMs. */
  setLocal(state) {
    const { deviceId, ...rest } = state ?? {};
    this.local = { ...this.local, ...rest, deviceId: this.deviceId };
    this._scheduleSend();
  }

  /** Register a transport. Returns a function that removes it. */
  addSink(sink) {
    this.sinks.add(sink);
    if (this.sinks.size === 1) this._startHeartbeat();
    this._scheduleSend();
    return () => {
      this.sinks.delete(sink);
      if (this.sinks.size === 0) this._stopHeartbeat();
    };
  }

  /** A presence message from a peer. Ignores our own echoes and anything malformed or already stale. */
  receive(msg) {
    if (!msg || typeof msg.deviceId !== 'string' || typeof msg.at !== 'number') return false;
    if (msg.deviceId === this.deviceId) return false;
    const now = this.now();
    if (now - msg.at > this.staleMs) return false; // a queued message from long ago
    this.peerMap.set(msg.deviceId, { ...msg, seenAt: now });
    this._notify();
    return true;
  }

  /** The peers seen recently, by name. Silent peers are removed here. */
  peers() {
    const removed = this._prune();
    if (removed) this._notify();
    return [...this.peerMap.values()].sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '') || (a.deviceId < b.deviceId ? -1 : 1));
  }

  /** Called on every change of the peer list. Returns an unsubscribe function. */
  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  destroy() {
    this.clearTimer(this.sendTimer);
    this._stopHeartbeat();
    this.sinks.clear();
    this.listeners.clear();
  }

  _prune() {
    const cutoff = this.now() - this.staleMs;
    let removed = false;
    for (const [id, peer] of this.peerMap) {
      if (peer.seenAt < cutoff) {
        this.peerMap.delete(id);
        removed = true;
      }
    }
    return removed;
  }

  _notify() {
    const snapshot = this.peers();
    for (const listener of this.listeners) listener(snapshot);
  }

  _scheduleSend() {
    if (this.sinks.size === 0 || this.sendTimer !== null) return;
    const wait = Math.max(0, this.lastSent + this.minIntervalMs - this.now());
    this.sendTimer = this.setTimer(() => {
      this.sendTimer = null;
      this._send();
    }, wait);
  }

  _send() {
    if (this.sinks.size === 0) return;
    this.lastSent = this.now();
    const msg = { ...this.local, at: this.lastSent };
    for (const sink of this.sinks) sink(msg);
  }

  _startHeartbeat() {
    const tick = () => {
      this._send();
      if (this._prune()) this._notify();
      this.heartbeatTimer = this.setTimer(tick, this.heartbeatMs);
    };
    this.heartbeatTimer = this.setTimer(tick, this.heartbeatMs);
  }

  _stopHeartbeat() {
    this.clearTimer(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }
}
