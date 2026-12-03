// Chat operations on the shared Yjs document (TPT Solutions, MIT OR Apache-2.0).
//
// Schema: one append-only log, doc.getArray('chat'), of Y.Map messages:
//   { id, room, author, authorName, ts, body, replyTo, reactions: Y.Map<"emoji|author" -> true> }
// `room` is a room id ("room_general") or a DM key ("dm_<a>_<b>"). DM bodies are sealed
// ciphertext (base64); see dm.js.
//
// A single log rather than one array per room avoids a race: if two devices created the same
// room array at the same time, one device's messages would be lost when the map key collided.
// Recorded in docs/adr/0018-chat-log-schema.md.

import * as Y from 'yjs';
import { compareMessages } from './model.js';

export const CHAT_ARRAY = 'chat';

function log(doc) {
  return doc.getArray(CHAT_ARRAY);
}

/**
 * Append a message to the log.
 * @param {Y.Doc} doc
 * @param {{ id: string, room: string, author: string, authorName: string, ts: number, body: string, replyTo?: string|null }} msg
 */
export function appendMessage(doc, msg) {
  const item = new Y.Map();
  doc.transact(() => {
    item.set('id', msg.id);
    item.set('room', msg.room);
    item.set('author', msg.author);
    item.set('authorName', msg.authorName ?? '');
    item.set('ts', msg.ts);
    item.set('body', msg.body);
    item.set('replyTo', msg.replyTo ?? null);
    // Created in the same transaction as the message, so there is no create-create race.
    item.set('reactions', new Y.Map());
    log(doc).push([item]);
  });
  return msg.id;
}

/** Find a message's Y.Map by id. */
function findItem(doc, id) {
  return log(doc).toArray().find((item) => item.get('id') === id) ?? null;
}

/**
 * Add the reaction if absent, remove it if present. Keyed by (emoji, author), so two devices
 * toggling the same reaction converge instead of duplicating.
 */
export function toggleReaction(doc, messageId, emoji, author) {
  const item = findItem(doc, messageId);
  if (!item) throw new Error(`No message with id ${messageId}`);
  const reactions = item.get('reactions');
  const key = `${emoji}|${author}`;
  doc.transact(() => {
    if (reactions.has(key)) reactions.delete(key);
    else reactions.set(key, true);
  });
  return reactions.has(key);
}

/**
 * Plain snapshot of every message, with reactions summarised by emoji.
 * @param {Y.Doc} doc
 * @param {string} me My device key, used to mark my own reactions.
 */
export function snapshot(doc, me) {
  return log(doc)
    .toArray()
    .map((item) => {
      const reactions = {};
      for (const key of item.get('reactions').keys()) {
        const [emoji, author] = key.split('|');
        const r = (reactions[emoji] ??= { count: 0, mine: false });
        r.count += 1;
        if (author === me) r.mine = true;
      }
      return {
        id: item.get('id'),
        room: item.get('room'),
        author: item.get('author'),
        authorName: item.get('authorName'),
        ts: item.get('ts'),
        body: item.get('body'),
        replyTo: item.get('replyTo'),
        reactions,
      };
    })
    .sort(compareMessages);
}

/** Messages in one conversation (room or DM), oldest first. */
export function conversation(doc, key, me) {
  return snapshot(doc, me).filter((m) => m.room === key);
}

/** A thread: the root message followed by its direct replies, oldest first. */
export function thread(doc, rootId, me) {
  return snapshot(doc, me).filter((m) => m.id === rootId || m.replyTo === rootId);
}

/** Every device key that has written a message to me in a DM, with the name it last used. */
export function dmContacts(doc, me, dmKeyOf) {
  const names = new Map();
  for (const m of snapshot(doc, me)) {
    if (!m.room.startsWith('dm_') || m.author === me) continue;
    if (dmKeyOf(m.author, me) !== m.room) continue;
    names.set(m.author, m.authorName);
  }
  return [...names].map(([key, name]) => ({ key, name }));
}
