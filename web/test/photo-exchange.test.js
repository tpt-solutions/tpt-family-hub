import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { PeerSync } from '../src/lib/sync/peer-sync.js';
import { FRAME_TRANSFER, FRAME_DOC, FRAME_STATE, unframe } from '../src/lib/sync/presence.js';
import { BlobExchange } from '../src/lib/album/exchange.js';
import { validManifest, manifestFor, CHUNK_BYTES, MAX_PHOTO_BYTES } from '../src/lib/album/transfer.js';
import { addPhoto } from '../src/lib/album/doc.js';
import { BLOB_STORE } from '../src/lib/album/storage.js';

class MemDb {
  constructor() {
    this.blobs = new Map();
  }
  async getBlob(store, key) {
    return this.blobs.get(`${store}/${key}`);
  }
  async putBlob(store, key, blob) {
    this.blobs.set(`${store}/${key}`, blob);
  }
}

/** A data channel pair. `tamper` may rewrite a frame on its way from one end to the other. */
function channelPair({ tamper = null } = {}) {
  const a = new Channel(tamper);
  const b = new Channel(tamper);
  a.peer = b;
  b.peer = a;
  return [a, b];
}

class Channel {
  constructor(tamper) {
    this.readyState = 'connecting';
    this.peer = null;
    this.tamper = tamper;
    this.onopen = null;
    this.onmessage = null;
    this.onclose = null;
  }
  send(data) {
    if (this.readyState !== 'open') throw new Error('channel not open');
    let copy = new Uint8Array(data).slice();
    if (this.tamper) copy = this.tamper(copy) ?? copy;
    this.peer.onmessage({ data: copy.buffer });
  }
}

function openBoth(a, b) {
  a.readyState = 'open';
  b.readyState = 'open';
  a.onopen?.();
  b.onopen?.();
}

function photoBytes(size) {
  const out = new Uint8Array(size);
  for (let i = 0; i < size; i++) out[i] = (i * 31 + 7) & 255;
  return out;
}

async function bytesOf(blob) {
  return new Uint8Array(await blob.arrayBuffer());
}

/** Two devices: A holds the photo's bytes; both hold the album metadata. */
function setup({ tamper, withBytesOnA = true, size = 3 * CHUNK_BYTES + 500, vaultDocBlob = null } = {}) {
  const docA = new Y.Doc();
  const docB = new Y.Doc();
  addPhoto(docA, { id: 'p1', takenAt: 1000, addedBy: 'Mum', storageKey: null, blobId: 'blob-1' });
  Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));
  const dbA = new MemDb();
  const dbB = new MemDb();
  const bytes = photoBytes(size);
  if (withBytesOnA) dbA.blobs.set(`${BLOB_STORE}/blob-1`, new Blob([bytes], { type: 'image/webp' }));
  if (vaultDocBlob) dbA.blobs.set(`${BLOB_STORE}/${vaultDocBlob}`, new Blob([bytes]));

  const [ca, cb] = channelPair({ tamper });
  const arrivals = [];
  const exA = { current: null };
  const exB = { current: null };
  const syncA = new PeerSync({
    doc: docA,
    channel: ca,
    onTransfer: (env) => exA.current.onMessage(env),
    onOpen: () => exA.current.resume(),
  });
  const syncB = new PeerSync({
    doc: docB,
    channel: cb,
    onTransfer: (env) => exB.current.onMessage(env),
    onOpen: () => exB.current.resume(),
  });
  exA.current = new BlobExchange({ db: dbA, doc: docA, send: (env) => syncA.sendTransfer(env) });
  exB.current = new BlobExchange({
    db: dbB,
    doc: docB,
    send: (env) => syncB.sendTransfer(env),
    onStored: (id) => arrivals.push(id),
    extraBlobIds: () => (vaultDocBlob ? [vaultDocBlob] : []),
  });
  return { ca, cb, dbA, dbB, bytes, arrivals, exA: exA.current, exB: exB.current, docA, docB };
}

test('a photo the other device lacks arrives byte for byte and is stored there', async () => {
  const s = setup();
  openBoth(s.ca, s.cb);
  await new Promise((r) => setTimeout(r, 50));
  const got = await s.dbB.getBlob(BLOB_STORE, 'blob-1');
  assert.ok(got, 'the photo was stored on B');
  assert.deepEqual(await bytesOf(got), s.bytes);
  assert.deepEqual(s.arrivals, ['blob-1']);
});

test('a corrupted chunk is refused and sent again, so the photo still arrives intact', async () => {
  let corrupted = false;
  const tamper = (bytes) => {
    if (corrupted || bytes[0] !== FRAME_TRANSFER) return bytes;
    const env = JSON.parse(new TextDecoder().decode(bytes.subarray(1)));
    if (env.msg.type !== 'chunk') return bytes;
    corrupted = true;
    const fake = new Uint8Array(CHUNK_BYTES); // all zeros: the hash will not match
    env.msg.data = Buffer.from(fake).toString('base64');
    return frameOf(env);
  };
  const s = setup({ tamper });
  openBoth(s.ca, s.cb);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(corrupted, true);
  const got = await s.dbB.getBlob(BLOB_STORE, 'blob-1');
  assert.ok(got, 'the photo arrived after the resend');
  assert.deepEqual(await bytesOf(got), s.bytes);
});

test('a peer that does not hold the photo answers unavailable, and nothing is stored', async () => {
  const s = setup({ withBytesOnA: false });
  openBoth(s.ca, s.cb);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(await s.dbB.getBlob(BLOB_STORE, 'blob-1'), undefined);
  assert.deepEqual(s.arrivals, []);
});

test('a photo already held is not requested again', async () => {
  const s = setup();
  s.dbB.blobs.set(`${BLOB_STORE}/blob-1`, new Blob([s.bytes]));
  openBoth(s.ca, s.cb);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(s.arrivals, []);
});

test('closing the exchange stops it watching the document', () => {
  const doc = new Y.Doc();
  let requests = 0;
  const ex = new BlobExchange({ db: new MemDb(), doc, send: () => requests++ });
  ex.close();
  addPhoto(doc, { id: 'p9', takenAt: 5, addedBy: 'Dad', blobId: 'b9' });
  return new Promise((r) => setTimeout(r, 700)).then(() => assert.equal(requests, 0));
});

test('malformed transfer messages are ignored, not thrown', async () => {
  const s = setup();
  await s.exB.onMessage(null);
  await s.exB.onMessage({ blobId: 42, msg: { type: 'request' } });
  await s.exB.onMessage({ blobId: 'x', msg: { type: 'chunk', index: 'zero', data: 7 } });
  await s.exB.onMessage({ blobId: 'x', msg: { type: 'manifest', manifest: { size: -1 } } });
  assert.equal(s.exB.receivers.size, 0);
});

test('validManifest accepts a manifest the sender made and refuses ones that claim too much', async () => {
  const blob = new Blob([photoBytes(40 * 1024)]);
  const m = await manifestFor(blob);
  const clean = { size: m.size, chunkBytes: m.chunkBytes, total: m.total, sha256: m.sha256, chunkHashes: m.chunkHashes };
  assert.deepEqual(validManifest(clean), clean);
  assert.equal(validManifest({ ...clean, size: MAX_PHOTO_BYTES + 1, total: Math.ceil((MAX_PHOTO_BYTES + 1) / clean.chunkBytes) }), null);
  assert.equal(validManifest({ ...clean, total: clean.total + 1 }), null);
  assert.equal(validManifest({ ...clean, chunkHashes: clean.chunkHashes.slice(1) }), null);
  assert.equal(validManifest({ ...clean, sha256: 'nothex' }), null);
  assert.equal(validManifest(null), null);
});

test('transfer frames are a known kind and do not disturb the document frames', () => {
  const { kind } = unframe(frameOf({ blobId: 'b', msg: { type: 'want', missing: [] } }));
  assert.equal(kind, FRAME_TRANSFER);
  assert.notEqual(FRAME_TRANSFER, FRAME_DOC);
  assert.notEqual(FRAME_TRANSFER, FRAME_STATE);
});

function frameOf(obj) {
  const body = new TextEncoder().encode(JSON.stringify(obj));
  const out = new Uint8Array(body.length + 1);
  out[0] = FRAME_TRANSFER;
  out.set(body, 1);
  return out;
}

test('a vault document the unlocked vault asks for travels like a photo, and nothing else is requested', async () => {
  const s = setup({ vaultDocBlob: 'doc-abc' });
  openBoth(s.ca, s.cb);
  await new Promise((r) => setTimeout(r, 60));
  const got = await s.dbB.getBlob(BLOB_STORE, 'doc-abc');
  assert.ok(got, 'the sealed document arrived');
  assert.deepEqual(await bytesOf(got), s.bytes);
  assert.deepEqual(s.arrivals.sort(), ['blob-1', 'doc-abc'].sort());
});

test('an unavailable answer is remembered until the next link-up, so the same photo is not asked for on every edit', async () => {
  const s = setup({ withBytesOnA: false });
  openBoth(s.ca, s.cb);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(s.exB.unavailable.has('blob-1'), true);
  // Count the requests B sends from now on.
  let requests = 0;
  const realSend = s.exB.send;
  s.exB.send = (env) => {
    if (env.msg?.type === 'request') requests += 1;
    return realSend(env);
  };
  await s.exB.requestMissing();
  assert.equal(requests, 0, 'not asked again on this link');
  // A new link-up forgets the refusal and asks again.
  await s.exB.resume();
  assert.equal(requests, 1, 'asked again after the link came back');
});
