// P2P Mode sync: Yjs updates and presence over one RTCDataChannel to one paired device (TPT Solutions, MIT OR Apache-2.0).
// When the channel opens, each side sends its state vector and the other replies with only the updates
// it lacks (delta sync, see delta.js), so anything written while apart reaches the other side. After
// that, local edits are forwarded as they happen. Remote edits are applied with
// origin 'remote' so they are not echoed back. Frames: see presence.js (FRAME_DOC, FRAME_PRESENCE).

import * as Y from 'yjs';
import { frame, unframe, encodePresence, decodePresence, FRAME_DOC, FRAME_STATE, FRAME_TRANSFER } from './presence.js';
import { announceFrame, parseVector, diffFrameFor, replyFrameFor } from './delta.js';

export class PeerSync {
  /**
   * @param {{
   *   doc: Y.Doc,
   *   channel: RTCDataChannel,
   *   presence?: import('./presence.js').PresenceStore | null,
   *   onChange?: (s: { open: boolean }) => void,
   * }} options
   */
  constructor({ doc, channel, presence = null, onChange = () => {}, onTransfer = () => {}, onOpen = () => {} }) {
    this.doc = doc;
    this.channel = channel;
    this.presence = presence;
    this.onChange = onChange;
    this.onTransfer = onTransfer;
    this.onOpen = onOpen;
    this.open = channel.readyState === 'open';
    this.channel.binaryType = 'arraybuffer';

    this._onUpdate = (update, origin) => {
      if (origin === 'remote' || !this.open) return;
      this.channel.send(frame(FRAME_DOC, update));
    };
    this.doc.on('update', this._onUpdate);
    this.removePresenceSink = presence ? presence.addSink((msg) => this._sendPresence(msg)) : null;

    channel.onopen = () => {
      this.open = true;
      this._announce();
      this.onChange({ open: true });
      this.onOpen();
    };
    channel.onmessage = (ev) => {
      try {
        const { kind, body } = unframe(new Uint8Array(ev.data));
        if (kind === FRAME_DOC) {
          Y.applyUpdate(this.doc, body, 'remote');
        } else if (kind === FRAME_STATE) {
          // The other side says what it has. Send back only what it lacks. An announce also asks for its
          // own vector back, so whichever side was listening first still ends up with the other's updates.
          const { announce, vector } = parseVector(body);
          this.channel.send(diffFrameFor(this.doc, vector));
          if (announce) this.channel.send(replyFrameFor(this.doc));
        } else if (kind === FRAME_TRANSFER) {
          this.onTransfer(JSON.parse(new TextDecoder().decode(body)));
        } else {
          const msg = decodePresence(body);
          if (msg) this.presence?.receive(msg);
        }
      } catch (err) {
        console.warn('Dropped a malformed frame from a paired device', err);
      }
    };
    channel.onclose = () => this.close();

    if (this.open) {
      this._announce();
      this.onChange({ open: true });
      this.onOpen();
    }
  }

  /** Send a photo-transfer message to the paired device. Dropped silently when the link is down. */
  sendTransfer(message) {
    if (!this.open) return false;
    this.channel.send(frame(FRAME_TRANSFER, new TextEncoder().encode(JSON.stringify(message))));
    return true;
  }

  /** On each link-up, send our state vector. The other side replies with the updates we lack. */
  _announce() {
    this.channel.send(announceFrame(this.doc));
  }

  _sendPresence(msg) {
    if (this.open) this.channel.send(encodePresence(msg));
  }

  close() {
    this.doc.off('update', this._onUpdate);
    this.removePresenceSink?.();
    this.removePresenceSink = null;
    const wasOpen = this.open;
    this.open = false;
    if (wasOpen) this.onChange({ open: false });
  }
}
