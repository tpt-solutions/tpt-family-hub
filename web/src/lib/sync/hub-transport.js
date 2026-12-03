// Hub Mode sync: Yjs updates and presence relayed through tpt-cortex (TPT Solutions, MIT OR Apache-2.0).
// Protocol: docs/adr/0012-hub-signalling-and-rooms.md. Sync design: docs/adr/0018-chat-log-schema.md.
// Presence framing and rules: docs/adr/0024-presence-backup-reliability.md.
//
// How it stays correct when devices are offline:
// - When this device joins a room, and when a peer joins, each side sends its full document
//   state to that peer. Yjs updates are idempotent, so resending is safe, and edits made while
//   offline reach peers on the next join.
// - When a peer is offline, the daemon queues the update for it (SQLite) and delivers it when
//   it joins. The recipient acks, and the daemon deletes the queued copy.
// - Presence is sent only to peers in the room. The daemon may queue it for an offline peer, so
//   receivers drop presence older than STALE_MS.
//
// Replies from the daemon arrive in the order requests were sent, so outstanding requests are
// matched by a FIFO queue. Inbound `signal` and `peer-joined` frames are not replies.

import * as Y from 'yjs';
import { bytesToBase64, base64ToBytes } from '../chat/dm.js';
import { frame, unframe, encodePresence, decodePresence, FRAME_DOC, FRAME_STATE } from './presence.js';
import { announceFrame, parseVector, diffFrameFor, replyFrameFor } from './delta.js';

const REPLY_OPS = new Set(['created', 'joined', 'sent', 'queued', 'acked', 'error']);

export class HubTransport {
  /**
   * @param {{
   *   doc: Y.Doc,
   *   deviceId: string,
   *   url: string,
   *   WebSocketImpl?: typeof WebSocket,
   *   reconnectMs?: number,
   *   backoff?: { next(): number, reset(): void } | null,
   *   presence?: import('./presence.js').PresenceStore | null,
   *   onStatus?: (s: HubStatus) => void,
   * }} options
   */
  constructor({ doc, deviceId, url, WebSocketImpl = globalThis.WebSocket, reconnectMs = 2000, backoff = null, presence = null, onStatus = () => {} }) {
    this.doc = doc;
    this.deviceId = deviceId;
    this.url = url;
    this.WebSocketImpl = WebSocketImpl;
    this.reconnectMs = reconnectMs;
    this.backoff = backoff;
    this.presence = presence;
    this.onStatus = onStatus;

    this.socket = null;
    this.room = null;          // room code once created or joined
    this.roomLost = false;     // set when the daemon no longer knows the room after a reconnect
    this.wantOpen = false;     // reconnect while true
    this.peers = new Set();    // device ids in the room
    this.inflight = [];        // FIFO of { op, counted? }; counted entries are document sends
    this.pending = 0;          // document sends not yet acknowledged by the daemon
    this.state = 'offline';    // offline | connecting | online
    this.reconnectTimer = null;

    this._onDocUpdate = (update, origin) => {
      if (origin === 'remote' || !this.room || this.state !== 'online') return;
      for (const peer of this.peers) this._sendFrame(peer, frame(FRAME_DOC, update));
    };
    this.doc.on('update', this._onDocUpdate);

    this.removePresenceSink = presence ? presence.addSink((msg) => this._sendPresence(msg)) : null;
  }

  get status() {
    return { state: this.state, pending: this.pending, peers: this.peers.size, room: this.room, roomLost: this.roomLost };
  }

  _emit() {
    this.onStatus(this.status);
  }

  /** Open the socket and keep it open, reconnecting after drops. */
  connect() {
    this.wantOpen = true;
    this._open();
  }

  disconnect() {
    this.wantOpen = false;
    clearTimeout(this.reconnectTimer);
    this.socket?.close();
  }

  _open() {
    if (this.socket && (this.state === 'connecting' || this.state === 'online')) return;
    this.state = 'connecting';
    this._emit();
    const ws = new this.WebSocketImpl(this.url);
    this.socket = ws;
    ws.onopen = () => {
      this.state = 'online';
      this.backoff?.reset();
      this.inflight = [];
      this.pending = 0;
      this._emit();
      // After a reconnect, rejoin and exchange full state, so edits made offline reach the room.
      // If the daemon has forgotten the room, the rejoin fails and roomLost tells the UI.
      if (this.room) {
        this.join(this.room)
          .then(() => {
            this.roomLost = false;
          })
          .catch(() => {
            this.roomLost = true;
            this._emit();
          });
      }
    };
    ws.onmessage = (ev) => this._onFrame(ev.data);
    ws.onclose = () => {
      if (this.socket === ws) this.socket = null;
      this.state = 'offline';
      this.peers.clear();
      this.inflight = [];
      this.pending = 0;
      this._emit();
      if (this.wantOpen) {
        clearTimeout(this.reconnectTimer);
        const delay = this.backoff ? this.backoff.next() : this.reconnectMs;
        this.reconnectTimer = setTimeout(() => this._open(), delay);
      }
    };
    ws.onerror = () => {
      // onclose follows and handles state and reconnection.
    };
  }

  _send(obj) {
    if (!this.socket || this.state !== 'online') return false;
    this.socket.send(JSON.stringify(obj));
    return true;
  }

  _request(obj) {
    const entry = { op: obj.op };
    this.inflight.push(entry);
    this._send(obj);
    return new Promise((resolve, reject) => {
      entry.resolve = resolve;
      entry.reject = reject;
    });
  }

  /** Create a new room and return its code. */
  create() {
    return this._request({ op: 'create', device: this.deviceId }).then((reply) => {
      this.room = reply.code;
      this.roomLost = false;
      this.peers.clear();
      this._emit();
      return reply.code;
    });
  }

  /** Join an existing room by code. Resolves with the peers already there. */
  join(code) {
    return this._request({ op: 'join', code, device: this.deviceId }).then((reply) => {
      this.room = code;
      this.roomLost = false;
      this.peers = new Set(reply.peers);
      this._emit();
      for (const peer of this.peers) this._announce(peer);
      return reply.peers;
    });
  }

  /** On joining or a new peer, send our state vector. The peer replies with the updates we lack. */
  _announce(peer) {
    this._sendFrame(peer, announceFrame(this.doc));
  }

  _sendFrame(peer, framed) {
    const payload = bytesToBase64(framed);
    const sent = this._send({ op: 'signal', to: peer, payload });
    if (sent) {
      // The daemon replies sent or queued, one per request. Track it so pending stays accurate.
      this.inflight.push({ op: 'signal', counted: true });
      this.pending += 1;
      this._emit();
    }
  }

  /** Presence goes to every peer in the room. It is not counted as pending: it is not data. */
  _sendPresence(msg) {
    if (!this.room || this.state !== 'online' || this.peers.size === 0) return;
    const payload = bytesToBase64(encodePresence(msg));
    for (const peer of this.peers) {
      if (this._send({ op: 'signal', to: peer, payload })) this.inflight.push({ op: 'signal', counted: false });
    }
  }

  _onFrame(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    if (REPLY_OPS.has(msg.op)) {
      this._onReply(msg);
      return;
    }

    if (msg.op === 'peer-joined') {
      this.peers.add(msg.device);
      this._announce(msg.device);
      this._emit();
      return;
    }

    if (msg.op === 'signal') {
      try {
        const { kind, body } = unframe(base64ToBytes(msg.payload));
        if (kind === FRAME_DOC) {
          Y.applyUpdate(this.doc, body, 'remote');
        } else if (kind === FRAME_STATE) {
          // The sender says what it has. Send back only what it lacks.
          if (msg.from) {
            const { announce, vector } = parseVector(body);
            this._sendFrame(msg.from, diffFrameFor(this.doc, vector));
            if (announce) this._sendFrame(msg.from, replyFrameFor(this.doc));
          }
        } else {
          const presence = decodePresence(body);
          if (presence) this.presence?.receive(presence);
        }
      } catch (err) {
        console.warn('Dropped a malformed frame', err);
      }
      // Queued mail carries an id. Acknowledge it so the daemon deletes its copy.
      if (msg.id !== undefined) {
        this.inflight.push({ op: 'ack' });
        this._send({ op: 'ack', ids: [msg.id] });
      }
    }
  }

  _onReply(msg) {
    const entry = this.inflight.shift();
    if (msg.op === 'sent' || msg.op === 'queued') {
      if (entry?.counted) {
        this.pending = Math.max(0, this.pending - 1);
        this._emit();
      }
      return;
    }
    if (!entry) return;
    if (msg.op === 'error') {
      if (entry.op === 'signal') {
        if (entry.counted) {
          this.pending = Math.max(0, this.pending - 1);
          this._emit();
        }
        return;
      }
      entry.reject?.(new Error(msg.reason));
      return;
    }
    entry.resolve?.(msg);
  }
}

/**
 * @typedef {{ state: 'offline'|'connecting'|'online', pending: number, peers: number, room: string|null, roomLost: boolean }} HubStatus
 */
