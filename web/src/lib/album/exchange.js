// Photo exchange between paired devices in P2P Mode (TPT Solutions, MIT OR Apache-2.0).
// Design: docs/adr/0022-album-storage.md. The chunk protocol is in transfer.js.
//
// Each device asks for the full-size photos it is missing (the album metadata says which photos exist and
// their blob ids), and serves the ones it holds. Every message is wrapped as { blobId, msg } and sent as one
// FRAME_TRANSFER frame. Photo bytes never enter the Yjs document.
//
// Wire messages (msg):
//   receiver -> {type:'request'}            please send this photo
//   sender   -> {type:'unavailable'}        this device does not hold it
//   then the transfer.js messages (manifest, want, chunk, sent) in either direction.

import { Sender, Receiver } from './transfer.js';
import { BLOB_STORE } from './storage.js';
import { timelineSnapshot } from './doc.js';

const WATCH_DELAY_MS = 500;

export class BlobExchange {
  /**
   * @param {{
   *   db: { getBlob: Function, putBlob: Function },
   *   doc: import('yjs').Doc,
   *   send: (envelope: object) => boolean,
   *   onStored?: (blobId: string) => void,
   * }} options
   */
  constructor({ db, doc, send, onStored = () => {}, extraBlobIds = () => [] }) {
    this.db = db;
    this.doc = doc;
    this.send = send;
    this.onStored = onStored;
    // Blob ids that are not photos, such as vault documents. Supplied by the UI while the vault is unlocked.
    this.extraBlobIds = extraBlobIds;
    this.senders = new Map(); // blobId -> Sender (we hold the photo, the peer asked)
    this.receivers = new Map(); // blobId -> Receiver (we want the photo)
    this.unavailable = new Set(); // blobIds a peer said it does not hold, until the next link-up
    this._timer = null;
    this._onDocUpdate = () => {
      // A photo may arrive in the document while the link is up. Coalesce bursts of edits.
      clearTimeout(this._timer);
      this._timer = setTimeout(() => this.requestMissing(), WATCH_DELAY_MS);
    };
    this.doc.on('update', this._onDocUpdate);
  }

  /** Stop watching the document and cancel any pending request. Call when the link goes down. */
  close() {
    this.doc.off('update', this._onDocUpdate);
    clearTimeout(this._timer);
    this._timer = null;
  }

  /** Route an incoming transfer message. Malformed envelopes are ignored. */
  async onMessage(envelope) {
    if (!envelope || typeof envelope.blobId !== 'string' || !envelope.msg || typeof envelope.msg.type !== 'string') return;
    const { blobId, msg } = envelope;
    if (msg.type === 'request') return this._serve(blobId);
    if (msg.type === 'want') return this.senders.get(blobId)?.onMessage(msg);
    if (msg.type === 'unavailable') {
      this.receivers.delete(blobId);
      this.unavailable.add(blobId);
      return;
    }
    if (msg.type === 'manifest' || msg.type === 'chunk' || msg.type === 'sent') {
      return this.receivers.get(blobId)?.onMessage(msg);
    }
  }

  async _serve(blobId) {
    const blob = await this.db.getBlob(BLOB_STORE, blobId).catch(() => undefined);
    if (!blob) return this.send({ blobId, msg: { type: 'unavailable' } });
    if (!this.senders.has(blobId)) {
      this.senders.set(blobId, new Sender({ blob, send: (inner) => this.send({ blobId, msg: inner }) }));
    }
    return this.senders.get(blobId).start();
  }

  /** Ask for every photo in the album that this device does not hold yet. Safe to call often. */
  async requestMissing() {
    const wanted = [...timelineSnapshot(this.doc).map((p) => p.blobId), ...this.extraBlobIds()];
    for (const blobId of wanted) {
      if (!blobId || this.receivers.has(blobId) || this.unavailable.has(blobId)) continue;
      // Mark it before the await, so a second call does not start a second receiver.
      this.receivers.set(blobId, null);
      const held = await this.db.getBlob(BLOB_STORE, blobId).catch(() => undefined);
      if (held) {
        this.receivers.delete(blobId);
        continue;
      }
      this.receivers.set(blobId, this._receiver(blobId));
      this.send({ blobId, msg: { type: 'request' } });
    }
  }

  _receiver(blobId) {
    return new Receiver({
      send: (inner) => this.send({ blobId, msg: inner }),
      onComplete: async (blob) => {
        try {
          await this.db.putBlob(BLOB_STORE, blobId, blob);
          this.receivers.delete(blobId);
          this.onStored(blobId);
        } catch {
          // Storage refused the write. Forget the transfer, so the next link-up asks again.
          this.receivers.delete(blobId);
        }
      },
    });
  }

  /** On each link-up: resume transfers in progress, and ask for anything still missing. */
  async resume() {
    this.unavailable.clear();
    for (const [blobId, receiver] of this.receivers) {
      if (!receiver) continue;
      if (receiver.manifest) receiver.resume();
      else this.send({ blobId, msg: { type: 'request' } });
    }
    await this.requestMissing();
  }
}
