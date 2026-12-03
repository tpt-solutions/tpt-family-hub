import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import * as mesh from 'tpt-family-mesh-core';

// Node has no fetch for file URLs in the wasm-bindgen web glue, so load the bytes directly.
const here = dirname(fileURLToPath(import.meta.url));
const wasmBytes = readFileSync(join(here, '..', 'node_modules', 'tpt-family-mesh-core', 'tpt_family_mesh_bg.wasm'));
mesh.initSync({ module: wasmBytes });

const SDP = 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=candidate:1 1 udp 2113937151 192.168.1.10 50000 typ host\r\n';

test('Magic Link join round trip through wasm', () => {
  const url = mesh.encodeJoinLink(SDP);
  assert.ok(url.startsWith('https://hub.tpt/#join='));
  assert.ok(url.length <= 1800);
  const decoded = mesh.decodeLink(url);
  assert.equal(decoded.kind, 'join');
  assert.equal(decoded.sdp, SDP);
});

test('reply link is decoded as reply', () => {
  const decoded = mesh.decodeLink(mesh.encodeReplyLink('answer-sdp'));
  assert.equal(decoded.kind, 'reply');
  assert.equal(decoded.sdp, 'answer-sdp');
});

test('damaged links throw a readable error', () => {
  assert.throws(() => mesh.decodeLink('https://example.com/'), /not a tpt-family-hub link/);
});

test('Noise XX handshake and transport encryption work through wasm', () => {
  const alice = mesh.generateKeypair();
  const bob = mesh.generateKeypair();
  const init = mesh.NoiseHandshake.initiator(alice.private, alice.public);
  const resp = mesh.NoiseHandshake.responder(bob.private, bob.public);

  resp.readMessage(init.writeMessage(new Uint8Array()));
  init.readMessage(resp.writeMessage(new Uint8Array()));
  resp.readMessage(init.writeMessage(new Uint8Array()));

  assert.equal(init.finished, true);
  assert.equal(resp.finished, true);
  assert.deepEqual(Array.from(init.remoteStatic()), Array.from(bob.public));
  assert.deepEqual(Array.from(resp.remoteStatic()), Array.from(alice.public));

  const a = init.intoTransport();
  const b = resp.intoTransport();
  const ct = a.encrypt(new TextEncoder().encode('hello from alice'));
  assert.equal(new TextDecoder().decode(b.decrypt(ct)), 'hello from alice');
});

test('a handshake cannot be used after it has become transport', () => {
  const alice = mesh.generateKeypair();
  const bob = mesh.generateKeypair();
  const init = mesh.NoiseHandshake.initiator(alice.private, alice.public);
  const resp = mesh.NoiseHandshake.responder(bob.private, bob.public);
  resp.readMessage(init.writeMessage(new Uint8Array()));
  init.readMessage(resp.writeMessage(new Uint8Array()));
  resp.readMessage(init.writeMessage(new Uint8Array()));
  init.intoTransport();
  assert.throws(() => init.writeMessage(new Uint8Array()), /already consumed/);
});
