// Chunked photo transfer over a P2P data channel, with resume (TPT Solutions, MIT OR Apache-2.0).
// Design: docs/adr/0022-album-storage.md. Every chunk and the whole file are checked with SHA-256.
//
// Protocol (JSON messages; chunk data is base64):
//   sender   -> {type:'manifest', manifest}
//   receiver -> {type:'want', missing:[...]}        asks for what it does not have
//   sender   -> {type:'chunk', index, data}         one per wanted index
//   sender   -> {type:'sent'}                       all wanted chunks went out; the receiver asks again if any are missing
//   receiver -> {type:'want', missing:[]}           done: the receiver has verified every chunk and the file

import { bytesToBase64, base64ToBytes } from '../chat/dm.js';

export const CHUNK_BYTES = 16 * 1024;
// Largest photo a peer may announce. The compression budget is 500 KB (ADR 0022); this leaves headroom.
export const MAX_PHOTO_BYTES = 2 * 1024 * 1024;
const MAX_CHUNKS = Math.ceil(MAX_PHOTO_BYTES / 1024);
const HEX64 = /^[0-9a-f]{64}$/;

/** Check a manifest from a peer before any memory is allocated for it. Returns a clean copy, or null. */
export function validManifest(m) {
  if (!m || typeof m !== 'object') return null;
  const { size, chunkBytes, total, sha256, chunkHashes } = m;
  if (!Number.isInteger(size) || size < 1 || size > MAX_PHOTO_BYTES) return null;
  if (!Number.isInteger(chunkBytes) || chunkBytes < 1024 || chunkBytes > 64 * 1024) return null;
  if (!Number.isInteger(total) || total < 1 || total > MAX_CHUNKS) return null;
  if (total !== Math.ceil(size / chunkBytes)) return null;
  if (typeof sha256 !== 'string' || !HEX64.test(sha256)) return null;
  if (!Array.isArray(chunkHashes) || chunkHashes.length !== total) return null;
  if (!chunkHashes.every((h) => typeof h === 'string' && HEX64.test(h))) return null;
  return { size, chunkBytes, total, sha256, chunkHashes };
}

async function sha256Hex(bytes) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Describe a blob for transfer: sizes, the whole-file hash, and a hash per chunk. */
export async function manifestFor(blob, { chunkBytes = CHUNK_BYTES } = {}) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const total = Math.max(1, Math.ceil(bytes.length / chunkBytes));
  const chunkHashes = [];
  for (let i = 0; i < total; i++) {
    chunkHashes.push(await sha256Hex(bytes.subarray(i * chunkBytes, (i + 1) * chunkBytes)));
  }
  return { size: bytes.length, chunkBytes, total, sha256: await sha256Hex(bytes), chunkHashes, bytes };
}

/** Sends a blob. Holds the bytes until the receiver has everything. */
export class Sender {
  constructor({ blob, send, chunkBytes }) {
    this.send = send;
    this.ready = manifestFor(blob, { chunkBytes }).then((m) => {
      this.manifest = { size: m.size, chunkBytes: m.chunkBytes, total: m.total, sha256: m.sha256, chunkHashes: m.chunkHashes };
      this.bytes = m.bytes;
      return this.manifest;
    });
  }

  async start() {
    await this.ready;
    this.send({ type: 'manifest', manifest: this.manifest });
  }

  async onMessage(msg) {
    await this.ready;
    if (msg.type !== 'want' || !Array.isArray(msg.missing)) return;
    for (const index of msg.missing) {
      if (!Number.isInteger(index) || index < 0 || index >= this.manifest.total) continue;
      const start = index * this.manifest.chunkBytes;
      const data = bytesToBase64(this.bytes.subarray(start, start + this.manifest.chunkBytes));
      this.send({ type: 'chunk', index, data });
    }
    this.send({ type: 'sent' });
  }
}

/** Receives a blob. Tracks what it has, so a dropped link resumes where it stopped. */
export class Receiver {
  constructor({ send, onComplete = () => {} }) {
    this.send = send;
    this.onComplete = onComplete;
    this.manifest = null;
    this.chunks = new Map();
    this.rejected = 0;
    this.done = false;
    this._queue = Promise.resolve();
  }

  missing() {
    if (!this.manifest) return [];
    const out = [];
    for (let i = 0; i < this.manifest.total; i++) if (!this.chunks.has(i)) out.push(i);
    return out;
  }

  /** Ask for everything still missing. Call again after a reconnect. */
  resume() {
    if (this.done) return;
    this.send({ type: 'want', missing: this.manifest ? this.missing() : [] });
  }

  /**
   * Messages are handled one at a time, in arrival order. A chunk's hash check is async, so without
   * this a 'sent' could be handled before the chunks it follows were stored, and the receiver would ask again.
   */
  onMessage(msg) {
    this._queue = this._queue.then(() => this._handle(msg)).catch(() => {});
    return this._queue;
  }

  async _handle(msg) {
    if (this.done) return;
    if (msg.type === 'manifest') {
      const manifest = validManifest(msg.manifest);
      if (!manifest) {
        this.rejected += 1;
        return;
      }
      this.manifest = manifest;
      return this.resume();
    }
    if (!this.manifest) return;
    if (msg.type === 'chunk' && Number.isInteger(msg.index) && typeof msg.data === 'string') {
      const bytes = base64ToBytes(msg.data);
      const expected = this.manifest.chunkHashes[msg.index];
      if (expected === undefined || (await sha256Hex(bytes)) !== expected) {
        this.rejected += 1;
        return;
      }
      this.chunks.set(msg.index, bytes);
      return;
    }
    if (msg.type === 'sent') {
      if (this.missing().length === 0) return this.finish();
      return this.resume();
    }
  }

  async finish() {
    const parts = [];
    for (let i = 0; i < this.manifest.total; i++) parts.push(this.chunks.get(i));
    const whole = new Uint8Array(this.manifest.size);
    let offset = 0;
    for (const p of parts) {
      whole.set(p, offset);
      offset += p.length;
    }
    if ((await sha256Hex(whole)) !== this.manifest.sha256) {
      // Every chunk matched, yet the file did not: the manifest is wrong. Start over rather than keep bad bytes.
      this.chunks.clear();
      return this.resume();
    }
    this.done = true;
    this.send({ type: 'want', missing: [] });
    this.onComplete(new Blob([whole], { type: 'image/webp' }));
  }
}
