// Chat tab: family rooms, direct messages, reactions, threads, and the room code for Hub Mode.
// The chat log lives in the shared Yjs document; DM bodies are ciphertext there and are opened here, in memory only.
import { useEffect, useState } from 'preact/hooks';
import {
  ROOMS,
  ROOM_LABELS,
  REACTIONS,
  dmKey,
  isDmKey,
  otherParty,
  normaliseBody,
  newMessageId,
  unreadCount,
} from '../lib/chat/model.js';
import { appendMessage, toggleReaction, snapshot, conversation, thread, dmContacts } from '../lib/chat/doc.js';
import { sealDm, openDm, messageAad } from '../lib/chat/dm.js';
import { createList, addItem, listsSnapshot } from '../lib/lists/doc.js';
import { itemFromPhrase } from '../lib/lists/model.js';
import { createEvent } from '../lib/calendar/doc.js';
import { eventFromPhrase } from '../lib/calendar/model.js';

const LAST_READ_PREFIX = 'tpt.lastRead.';
const HEX_KEY = /^[0-9a-f]{64}$/i;
const UNREADABLE = '🔒 Could not open this message';

function loadLastRead(storage = globalThis.localStorage) {
  const out = {};
  for (const room of ROOMS) out[room] = Number(storage?.getItem(LAST_READ_PREFIX + room) ?? 0);
  return out;
}

function saveLastRead(key, ts, storage = globalThis.localStorage) {
  try {
    storage?.setItem(LAST_READ_PREFIX + key, String(ts));
  } catch {
    // Storage may be full or disabled. Unread counts then reset on reload, which is harmless.
  }
}

function formatTime(ts) {
  return new Date(ts).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/**
 * @param {{
 *   doc: import('yjs').Doc,
 *   identity: { deviceId: string, privateKey: Uint8Array, name: string },
 *   mesh: any,
 *   mode: 'hub'|'p2p',
 *   hubRoom: string|null,
 *   hubStatus: { state: string, pending: number, peers: number }|null,
 *   peerCount: number,
 *   onCreateRoom: () => Promise<string>,
 *   onJoinRoom: (code: string) => Promise<void>,
 * }} props
 */
export function ChatView({ doc, identity, mesh, mode, hubRoom, hubStatus, hubNotice, peerCount, onCreateRoom, onJoinRoom }) {
  const me = identity.deviceId;
  const [, setTick] = useState(0);
  const [dismissed, setDismissed] = useState(() => new Set());
  const [current, setCurrent] = useState(ROOMS[0]);
  const [draft, setDraft] = useState('');
  const [replyTo, setReplyTo] = useState(null);
  const [threadRoot, setThreadRoot] = useState(null);
  const [threadDraft, setThreadDraft] = useState('');
  const [error, setError] = useState('');
  const [newDm, setNewDm] = useState('');
  const [roomCode, setRoomCode] = useState('');
  const [lastRead, setLastRead] = useState(loadLastRead);

  useEffect(() => {
    const bump = () => setTick((n) => n + 1);
    doc.on('update', bump);
    return () => doc.off('update', bump);
  }, [doc]);

  const all = snapshot(doc, me);
  const messages = conversation(doc, current, me);
  const contacts = dmContacts(doc, me, dmKey);

  // Keep the selected conversation marked as read.
  useEffect(() => {
    const newest = messages.reduce((max, m) => Math.max(max, m.ts), 0);
    if (newest > (lastRead[current] ?? 0)) {
      saveLastRead(current, newest);
      setLastRead((prev) => ({ ...prev, [current]: newest }));
    }
  });

  function textOf(m) {
    if (!isDmKey(m.room)) return m.body;
    const other = otherParty(m.room, me);
    if (!other) return UNREADABLE;
    return openDm({ mesh, privateKey: identity.privateKey, theirKeyHex: other, aad: messageAad(m.room, m.author, m.id), body: m.body }) ?? UNREADABLE;
  }

  function unreadFor(key) {
    return unreadCount(
      all.filter((m) => m.room === key),
      lastRead[key] ?? 0,
      me,
    );
  }

  async function send(text, parentId) {
    setError('');
    try {
      const body = normaliseBody(text);
      const id = newMessageId();
      let stored = body;
      if (isDmKey(current)) {
        stored = sealDm({
          mesh,
          privateKey: identity.privateKey,
          theirKeyHex: otherParty(current, me),
          aad: messageAad(current, me, id),
          text: body,
        });
      }
      appendMessage(doc, {
        id,
        room: current,
        author: me,
        authorName: identity.name || 'Family member',
        ts: Date.now(),
        body: stored,
        replyTo: parentId ?? null,
      });
      return true;
    } catch (err) {
      setError(err.message);
      return false;
    }
  }

  /** Cross-app hook: "Buy milk" in a room offers to add milk to the Groceries list. */
  function addToGroceries(text) {
    setError('');
    try {
      const groceries = listsSnapshot(doc).find((l) => l.kind === 'shopping' && /grocer/i.test(l.name));
      let listId = groceries?.id;
      if (!listId) {
        listId = newMessageId();
        createList(doc, { id: listId, name: 'Groceries', kind: 'shopping' });
      }
      addItem(doc, listId, { id: newMessageId(), text });
    } catch (err) {
      setError(err.message);
    }
  }

  /** Cross-app hook: "Pick up kids at 3pm" offers a one-hour calendar event on the day it was sent. */
  function addToCalendar(event) {
    setError('');
    try {
      createEvent(doc, { ...event, title: event.title, assignees: [], location: '', recurrence: 'none', by: identity.name || 'Family member' });
    } catch (err) {
      setError(err.message);
    }
  }

  /** The suggestion for a message: a calendar event, else a Groceries item, else none. */
  function suggestionFor(m) {
    if (isDmKey(m.room) || dismissed.has(m.id)) return null;
    const event = eventFromPhrase(m.body, m.ts);
    if (event) {
      return {
        label: `Add "${event.title}" to Calendar at ${formatTime(event.start)}`,
        run: () => addToCalendar(event),
      };
    }
    const item = itemFromPhrase(m.body);
    if (item) return { label: `Add "${item}" to Groceries`, run: () => addToGroceries(item) };
    return null;
  }

  /** Sync status in words, for the header. Hub Mode reports the socket; P2P Mode counts open channels. */
  function syncLabel() {
    if (mode === 'hub') {
      if (!hubStatus || hubStatus.state === 'connecting') return 'Connecting to the hub…';
      if (hubStatus.state === 'offline') return 'Offline: changes are saved on this device and will sync when the hub is back.';
      if (hubStatus.pending > 0) return `Sending ${hubStatus.pending}…`;
      return 'Synced with the hub';
    }
    return peerCount > 0
      ? `Synced with ${peerCount} paired device${peerCount === 1 ? '' : 's'}`
      : 'No paired device connected: changes are saved on this device.';
  }

  async function onSubmit(e) {
    e.preventDefault();
    if (await send(draft, replyTo)) {
      setDraft('');
      setReplyTo(null);
    }
  }

  async function onThreadSubmit(e) {
    e.preventDefault();
    if (await send(threadDraft, threadRoot)) setThreadDraft('');
  }

  function openDmWith(key) {
    setError('');
    if (!HEX_KEY.test(key)) {
      setError('A device key is 64 letters and numbers (0-9, a-f).');
      return;
    }
    if (key.toLowerCase() === me) {
      setError('That is this device.');
      return;
    }
    setCurrent(dmKey(me, key.toLowerCase()));
    setReplyTo(null);
    setThreadRoot(null);
    setNewDm('');
  }

  const roomLabel = (key) => (isDmKey(key) ? `Direct: ${contacts.find((c) => dmKey(me, c.key) === key)?.name ?? 'device ' + otherParty(key, me)?.slice(0, 8)}` : ROOM_LABELS[key]);
  const threadMessages = threadRoot ? thread(doc, threadRoot, me) : [];
  const byId = new Map(all.map((m) => [m.id, m]));

  return (
    <section class="chat" aria-label="Chat">
      <aside class="chat-sidebar" aria-label="Conversations">
        <h2>Rooms</h2>
        <ul class="convo-list">
          {ROOMS.map((key) => (
            <li key={key}>
              <button type="button" class={current === key ? 'selected' : ''} onClick={() => setCurrent(key)}>
                {ROOM_LABELS[key]}
                {unreadFor(key) > 0 && <span class="unread" aria-label={`${unreadFor(key)} unread`}>{unreadFor(key)}</span>}
              </button>
            </li>
          ))}
        </ul>

        <h2>Direct messages</h2>
        <ul class="convo-list">
          {contacts.map((c) => {
            const key = dmKey(me, c.key);
            return (
              <li key={key}>
                <button type="button" class={current === key ? 'selected' : ''} onClick={() => setCurrent(key)}>
                  {c.name || 'Family member'}
                  {unreadFor(key) > 0 && <span class="unread" aria-label={`${unreadFor(key)} unread`}>{unreadFor(key)}</span>}
                </button>
              </li>
            );
          })}
          {isDmKey(current) && !contacts.some((c) => dmKey(me, c.key) === current) && (
            <li>
              <button type="button" class="selected">{roomLabel(current)}</button>
            </li>
          )}
        </ul>
        <details class="new-dm">
          <summary>Start a direct message</summary>
          <label for="new-dm-key">Their device key</label>
          <input id="new-dm-key" value={newDm} onInput={(e) => setNewDm(e.currentTarget.value.trim())} placeholder="64 characters" />
          <button type="button" onClick={() => openDmWith(newDm)} disabled={!newDm}>Open</button>
        </details>
        <details class="device-key">
          <summary>This device's key</summary>
          <p class="mono" aria-label="Your device key">{me}</p>
          <p class="meta">Share it only with family members, so they can message you directly.</p>
        </details>
      </aside>

      <div class="chat-main">
        <header class="chat-head">
          <h2>{roomLabel(current)}</h2>
          <span class="sync" role="status" aria-live="polite">{syncLabel()}</span>
        </header>

        {mode === 'hub' && (
          <div class="hub-room">
            {hubNotice && <p class="error" role="alert">{hubNotice}</p>}
            {hubRoom ? (
              <p class="meta">Family room code: <strong class="mono">{hubRoom}</strong></p>
            ) : (
              <>
                <button type="button" onClick={() => onCreateRoom().catch((err) => setError(err.message))}>
                  Create family room
                </button>
                <form
                  class="row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    onJoinRoom(roomCode.trim()).catch((err) => setError(err.message));
                  }}
                >
                  <label for="room-code">Or join with a code</label>
                  <input id="room-code" inputMode="numeric" value={roomCode} onInput={(e) => setRoomCode(e.currentTarget.value)} placeholder="6 digits" />
                  <button type="submit" disabled={!/^\d{6}$/.test(roomCode.trim())}>Join</button>
                </form>
              </>
            )}
          </div>
        )}

        {error && <p class="error" role="alert">{error}</p>}

        <ol class="messages" aria-label="Messages">
          {messages.length === 0 && <li class="muted">No messages yet.</li>}
          {messages.map((m) => (
            <li class="msg" key={m.id}>
              <div class="msg-head">
                <strong>{m.authorName || 'Family member'}</strong>
                <time dateTime={new Date(m.ts).toISOString()}>{formatTime(m.ts)}</time>
                {m.replyTo && byId.has(m.replyTo) && <span class="meta">replying to {byId.get(m.replyTo).authorName}</span>}
              </div>
              <p class="msg-body">{textOf(m)}</p>
              {suggestionFor(m) && (
                <p class="suggestion">
                  <button type="button" onClick={() => suggestionFor(m).run()}>
                    {suggestionFor(m).label}
                  </button>
                  <button type="button" class="ghost" onClick={() => setDismissed(new Set(dismissed).add(m.id))}>
                    Dismiss
                  </button>
                </p>
              )}
              <div class="msg-actions">
                <div class="reactions" role="group" aria-label="Reactions">
                  {REACTIONS.map((emoji) => {
                    const r = m.reactions[emoji];
                    return (
                      <button
                        key={emoji}
                        type="button"
                        class={`reaction${r?.mine ? ' mine' : ''}`}
                        aria-pressed={Boolean(r?.mine)}
                        onClick={() => toggleReaction(doc, m.id, emoji, me)}
                      >
                        <span aria-hidden="true">{emoji}</span>
                        {r ? <span class="count">{r.count}</span> : null}
                        <span class="sr-only">{emoji}</span>
                      </button>
                    );
                  })}
                </div>
                <button type="button" class="ghost" onClick={() => setReplyTo(m.id)}>Reply</button>
                <button type="button" class="ghost" onClick={() => setThreadRoot(m.replyTo ?? m.id)}>Thread</button>
              </div>
            </li>
          ))}
        </ol>

        {replyTo && (
          <p class="meta">
            Replying to {byId.get(replyTo)?.authorName ?? 'a message'}{' '}
            <button type="button" class="ghost" onClick={() => setReplyTo(null)}>Cancel</button>
          </p>
        )}
        <form class="composer" onSubmit={onSubmit}>
          <label class="sr-only" for="composer">Message</label>
          <textarea
            id="composer"
            rows={2}
            maxLength={4000}
            value={draft}
            onInput={(e) => setDraft(e.currentTarget.value)}
            placeholder={isDmKey(current) ? 'Private message' : `Message ${ROOM_LABELS[current] ?? ''}`}
          />
          <button type="submit" class="primary" disabled={!draft.trim()}>Send</button>
        </form>
      </div>

      {threadRoot && (
        <aside class="thread" aria-label="Thread">
          <header class="chat-head">
            <h2>Thread</h2>
            <button type="button" class="ghost" onClick={() => setThreadRoot(null)}>Close</button>
          </header>
          <ol class="messages">
            {threadMessages.map((m) => (
              <li class="msg" key={m.id}>
                <div class="msg-head">
                  <strong>{m.authorName || 'Family member'}</strong>
                  <time dateTime={new Date(m.ts).toISOString()}>{formatTime(m.ts)}</time>
                </div>
                <p class="msg-body">{textOf(m)}</p>
              </li>
            ))}
          </ol>
          <form class="composer" onSubmit={onThreadSubmit}>
            <label class="sr-only" for="thread-composer">Reply in thread</label>
            <textarea id="thread-composer" rows={2} maxLength={4000} value={threadDraft} onInput={(e) => setThreadDraft(e.currentTarget.value)} />
            <button type="submit" class="primary" disabled={!threadDraft.trim()}>Reply</button>
          </form>
        </aside>
      )}
    </section>
  );
}
