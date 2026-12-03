import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sender, Receiver, manifestFor, CHUNK_BYTES } from '../src/lib/album/transfer.js';
import { base64ToBytes, bytesToBase64 } from '../src/lib/chat/dm.js';

// A pair of directed queues with faults: drop a chunk once, corrupt a chunk once, or cut the link after N chunks.
function network(faults = {}) {
  const state = { connected: true, delivered: 0, dropOnce: new Set(faults.dropOnce ?? []), corruptOnce: new Set(faults.corruptOnce ?? []), cutAfter: faults.cutAfter ?? null };
  const queue = [];
  const endpoints = {};
  const send = (to) => (msg) => {
    queue.push({ to, msg });
  };
  async function flush() {
    while (queue.length) {
      let { to, msg } = queue.shift();
      if (!state.connected) continue;
      if (msg.type === 'chunk') {
        if (state.dropOnce.delete(msg.index)) continue;
        if (state.corruptOnce.delete(msg.index)) {
          const bytes = base64ToBytes(msg.data);
          bytes[0] ^= 0xff;
          msg = { ...msg, data: bytesToBase64(bytes) };
        }
        state.delivered += 1;
        if (state.cutAfter !== null && state.delivered >= state.cutAfter) state.connected = false;
      }
      await endpoints[to].onMessage(msg);
    }
  }
  return { state, endpoints, send, flush };
}

async function randomBlob(size) {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i += 65536) globalThis.crypto.getRandomValues(bytes.subarray(i, Math.min(size, i + 65536)));
  return new Blob([bytes], { type: 'image/webp' });
}

async function pair({ blob, faults }) {
  const net = network(faults);
  const sender = new Sender({ blob, send: net.send('receiver') });
  let completed = null;
  const receiver = new Receiver({ send: net.send('sender'), onComplete: (b) => (completed = b) });
  net.endpoints.sender = sender;
  net.endpoints.receiver = receiver;
  await sender.start();
  await net.flush();
  return { net, sender, receiver, get completed() { return completed; } };
}

test('a clean transfer reproduces the file exactly', async () => {
  const blob = await randomBlob(100 * 1024);
  const t = await pair({ blob });
  assert.ok(t.completed, 'receiver completed');
  assert.deepEqual(new Uint8Array(await t.completed.arrayBuffer()), new Uint8Array(await blob.arrayBuffer()));
  assert.equal(t.receiver.rejected, 0);
});

test('the manifest splits the file into 16 KiB chunks with a hash for each', async () => {
  const blob = await randomBlob(CHUNK_BYTES * 2 + 10);
  const m = await manifestFor(blob);
  assert.equal(m.total, 3);
  assert.equal(m.chunkHashes.length, 3);
  assert.equal(m.sha256.length, 64);
});

test('a dropped chunk is requested again and the file still completes', async () => {
  const blob = await randomBlob(100 * 1024);
  const t = await pair({ blob, faults: { dropOnce: [2] } });
  assert.ok(t.completed, 'completed after the re-request');
  assert.deepEqual(new Uint8Array(await t.completed.arrayBuffer()), new Uint8Array(await blob.arrayBuffer()));
});

test('a corrupted chunk is rejected, asked for again, and the good copy is kept', async () => {
  const blob = await randomBlob(100 * 1024);
  const t = await pair({ blob, faults: { corruptOnce: [1] } });
  assert.equal(t.receiver.rejected, 1);
  assert.ok(t.completed, 'completed with the good copy');
  assert.deepEqual(new Uint8Array(await t.completed.arrayBuffer()), new Uint8Array(await blob.arrayBuffer()));
});

test('a link that drops partway resumes from what the receiver already has', async () => {
  const blob = await randomBlob(100 * 1024);
  const t = await pair({ blob, faults: { cutAfter: 3 } });
  assert.equal(t.completed, null, 'not complete while the link is down');
  const have = t.receiver.chunks.size;
  assert.ok(have >= 1 && have < 7, `receiver kept ${have} chunks`);

  t.net.state.connected = true;
  t.net.state.cutAfter = null;
  t.receiver.resume();
  await t.net.flush();
  assert.ok(t.completed, 'completed after reconnect');
  assert.deepEqual(new Uint8Array(await t.completed.arrayBuffer()), new Uint8Array(await blob.arrayBuffer()));
});
