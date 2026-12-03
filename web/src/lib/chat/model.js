// Chat model: rooms, direct-message keys, ids, validation, and deterministic ordering (TPT Solutions, MIT OR Apache-2.0).
// Pure functions only, so the rules can be tested without a browser or Yjs.

export const ROOMS = ['room_general', 'room_parents', 'room_kids'];

export const ROOM_LABELS = {
  room_general: '#general',
  room_parents: '#parents',
  room_kids: '#kids',
};

export const REACTIONS = ['👍', '❤️', '😂', '🎉'];

export const MAX_BODY_CHARS = 4000;

/** Whether a conversation key is a direct message (dm_<a>_<b>) rather than a room. */
export function isDmKey(key) {
  return typeof key === 'string' && key.startsWith('dm_');
}

/**
 * The conversation key for a direct message between two device public keys (hex).
 * Sorted, so both sides compute the same key: dm_<a>_<b>.
 */
export function dmKey(keyA, keyB) {
  const [a, b] = [keyA, keyB].sort();
  return `dm_${a}_${b}`;
}

/** The other device's key in a DM key, given my key. Returns null if I am not in it. */
export function otherParty(key, myKey) {
  if (!isDmKey(key)) return null;
  const [a, b] = key.slice(3).split('_');
  if (a === myKey) return b;
  if (b === myKey) return a;
  return null;
}

/**
 * Validate and normalise a message body. Trims whitespace, rejects empty and over-long text.
 * @param {string} text
 * @returns {string}
 */
export function normaliseBody(text) {
  const trimmed = String(text ?? '').trim();
  if (trimmed.length === 0) {
    throw new Error('Message is empty.');
  }
  if (trimmed.length > MAX_BODY_CHARS) {
    throw new Error(`Message is longer than ${MAX_BODY_CHARS} characters.`);
  }
  return trimmed;
}

/**
 * Total order for messages: timestamp, then id. Every device sorts the same messages the same way,
 * even when two were sent at the same millisecond.
 */
export function compareMessages(a, b) {
  if (a.ts !== b.ts) return a.ts - b.ts;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

/** Random message id. Uses crypto.randomUUID where available (browsers and Node 22). */
export function newMessageId(randomUUID = globalThis.crypto?.randomUUID?.bind(globalThis.crypto)) {
  if (!randomUUID) {
    throw new Error('crypto.randomUUID is not available');
  }
  return randomUUID();
}

/** Unread count: messages in `messages` newer than `lastReadTs` and not written by `me`. */
export function unreadCount(messages, lastReadTs, me) {
  return messages.filter((m) => m.ts > lastReadTs && m.author !== me).length;
}
