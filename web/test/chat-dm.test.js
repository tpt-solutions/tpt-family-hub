import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import * as Y from 'yjs';
import * as mesh from 'tpt-family-mesh-core';
import { sealDm, openDm, messageAad, bytesToHex, hexToBytes } from '../src/lib/chat/dm.js';
import { dmKey } from '../src/lib/chat/model.js';
import { appendMessage, snapshot } from '../src/lib/chat/doc.js';

const here = dirname(fileURLToPath(import.meta.url));
const wasmBytes = readFileSync(join(here, '..', 'node_modules', 'tpt-family-mesh-core', 'tpt_family_mesh_bg.wasm'));
mesh.initSync({ module: wasmBytes });

function device() {
  const kp = mesh.generateKeypair();
  return { privateKey: new Uint8Array(kp.private), publicKeyHex: bytesToHex(new Uint8Array(kp.public)) };
}

/** Seal from `from` to `to` for message `id` in the DM between them. */
function seal(from, to, id, text) {
  const room = dmKey(from.publicKeyHex, to.publicKeyHex);
  return sealDm({ mesh, privateKey: from.privateKey, theirKeyHex: to.publicKeyHex, aad: messageAad(room, from.publicKeyHex, id), text });
}

/** Open as `reader` the message `id` claimed to be from `author`, in `room`. */
function open(reader, other, room, author, id, body) {
  return openDm({ mesh, privateKey: reader.privateKey, theirKeyHex: other.publicKeyHex, aad: messageAad(room, author, id), body });
}

test('a DM sealed by Alice opens for Bob, with the same key on both sides', () => {
  const alice = device();
  const bob = device();
  const room = dmKey(alice.publicKeyHex, bob.publicKeyHex);
  const body = seal(alice, bob, 'm1', 'pick up milk');
  assert.equal(open(bob, alice, room, alice.publicKeyHex, 'm1', body), 'pick up milk');
});

test('a third device cannot open a DM', () => {
  const alice = device();
  const bob = device();
  const eve = device();
  const room = dmKey(alice.publicKeyHex, bob.publicKeyHex);
  const body = seal(alice, bob, 'm1', 'secret');
  assert.equal(open(eve, alice, room, alice.publicKeyHex, 'm1', body), null);
});

test('a DM moved into another conversation does not open', () => {
  const alice = device();
  const bob = device();
  const body = seal(alice, bob, 'm1', 'hi');
  assert.equal(open(bob, alice, 'room_general', alice.publicKeyHex, 'm1', body), null);
});

test('a DM copied to another message id does not open', () => {
  const alice = device();
  const bob = device();
  const room = dmKey(alice.publicKeyHex, bob.publicKeyHex);
  const body = seal(alice, bob, 'm1', 'transfer the money');
  assert.equal(open(bob, alice, room, alice.publicKeyHex, 'm2', body), null, 'replayed under a new id');
});

test('a DM re-attributed to another author does not open', () => {
  const alice = device();
  const bob = device();
  const room = dmKey(alice.publicKeyHex, bob.publicKeyHex);
  const body = seal(alice, bob, 'm1', 'I am sorry');
  // Bob cannot make Alice's words look like Bob's: the claimed author is part of the associated data.
  assert.equal(open(alice, bob, room, bob.publicKeyHex, 'm1', body), null);
});

test('the Yjs document holds only ciphertext for a DM', () => {
  const alice = device();
  const bob = device();
  const plaintext = 'the code for the back gate is 4471';
  const doc = new Y.Doc();
  const room = dmKey(alice.publicKeyHex, bob.publicKeyHex);
  appendMessage(doc, {
    id: 'd1',
    room,
    author: alice.publicKeyHex,
    authorName: 'Alice',
    ts: 1,
    body: seal(alice, bob, 'd1', plaintext),
    replyTo: null,
  });
  const haystack = new TextDecoder('utf-8', { fatal: false }).decode(Y.encodeStateAsUpdate(doc));
  assert.equal(haystack.includes('4471'), false);
  assert.equal(haystack.includes(plaintext), false);
});

test('tampered ciphertext does not open', () => {
  const alice = device();
  const bob = device();
  const room = dmKey(alice.publicKeyHex, bob.publicKeyHex);
  const body = seal(alice, bob, 'm1', 'hi');
  const bytes = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  bytes[bytes.length - 1] ^= 0x01;
  const tampered = btoa(String.fromCharCode(...bytes));
  assert.equal(open(bob, alice, room, alice.publicKeyHex, 'm1', tampered), null);
});

test('hexToBytes rejects malformed input', () => {
  assert.throws(() => hexToBytes('zz'), /not a hex/);
  assert.throws(() => hexToBytes('abc'), /not a hex/);
  assert.deepEqual(Array.from(hexToBytes('0aff')), [10, 255]);
});

test('a DM written through the chat log reads back through snapshot', () => {
  const alice = device();
  const bob = device();
  const doc = new Y.Doc();
  const room = dmKey(alice.publicKeyHex, bob.publicKeyHex);
  appendMessage(doc, {
    id: 'd1',
    room,
    author: alice.publicKeyHex,
    authorName: 'Alice',
    ts: 1,
    body: seal(alice, bob, 'd1', 'ok'),
    replyTo: null,
  });
  const [stored] = snapshot(doc, bob.publicKeyHex);
  assert.equal(open(bob, alice, stored.room, stored.author, stored.id, stored.body), 'ok');
});
