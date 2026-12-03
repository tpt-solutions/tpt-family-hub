import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { PeerSync } from '../src/lib/sync/peer-sync.js';
import { announceFrame, replyFrameFor, parseVector, diffFrameFor } from '../src/lib/sync/delta.js';
import { FRAME_STATE, FRAME_DOC, unframe } from '../src/lib/sync/presence.js';
import { appendMessage, snapshot } from '../src/lib/chat/doc.js';

function msg(id, ts, body) {
  return { id, room: 'room_general', author: 'aa', authorName: 'Mum', ts, body, replyTo: null };
}

function bodies(doc) {
  return snapshot(doc, 'nobody').map((m) => m.body);
}

/** Two ends of a data channel that count the bytes each end sends. */
function countingPair() {
  const a = new CountingChannel();
  const b = new CountingChannel();
  a.peer = b;
  b.peer = a;
  return [a, b];
}

class CountingChannel {
  constructor() {
    this.readyState = 'connecting';
    this.peer = null;
    this.onopen = null;
    this.onmessage = null;
    this.onclose = null;
    this.bytesSent = 0;
    this.framesSent = [];
    // When true, frames are lost in transit: the other end was not listening yet.
    this.dropping = false;
  }

  send(data) {
    if (this.readyState !== 'open') throw new Error('channel not open');
    const copy = new Uint8Array(data).slice();
    this.bytesSent += copy.length;
    this.framesSent.push(copy[0]);
    if (this.dropping) return;
    this.peer.onmessage({ data: copy.buffer });
  }

  // A real channel is open on both ends before either end hears from the other. Mark both ends open first.
  open() {
    this.readyState = 'open';
    if (this.peer) this.peer.readyState = 'open';
    this.onopen?.();
  }
}

test('announce and reply vectors round-trip through the frame helpers', () => {
  const doc = new Y.Doc();
  appendMessage(doc, msg('m1', 1, 'hello'));
  const announce = unframe(announceFrame(doc));
  assert.equal(announce.kind, FRAME_STATE);
  assert.deepEqual(parseVector(announce.body), { announce: true, vector: Y.encodeStateVector(doc) });
  const reply = unframe(replyFrameFor(doc));
  assert.equal(reply.kind, FRAME_STATE);
  assert.deepEqual(parseVector(reply.body), { announce: false, vector: Y.encodeStateVector(doc) });
});

test('a vector with an unknown flag or no vector is rejected', () => {
  assert.throws(() => parseVector(new Uint8Array([])));
  assert.throws(() => parseVector(new Uint8Array([7, 0])));
});

test('a diff against a vector holds only what the other side lacks', () => {
  const shared = new Y.Doc();
  appendMessage(shared, msg('old', 1, 'already known'));
  const remote = new Y.Doc();
  Y.applyUpdate(remote, Y.encodeStateAsUpdate(shared));

  appendMessage(shared, msg('new', 2, 'only new'));
  const { kind, body } = unframe(diffFrameFor(shared, Y.encodeStateVector(remote)));
  assert.equal(kind, FRAME_DOC);

  Y.applyUpdate(remote, body);
  assert.deepEqual(bodies(remote), ['already known', 'only new']);
});

test('a device that holds nothing gets the full document from a diff', () => {
  const full = new Y.Doc();
  appendMessage(full, msg('a', 1, 'one'));
  appendMessage(full, msg('b', 2, 'two'));
  const empty = new Y.Doc();
  Y.applyUpdate(empty, unframe(diffFrameFor(full, Y.encodeStateVector(empty))).body);
  assert.deepEqual(bodies(empty), ['one', 'two']);
});

test('reconnect exchanges vectors and diffs, not the whole document', () => {
  const phone = new Y.Doc();
  const tablet = new Y.Doc();
  // A long shared history that both devices already have.
  for (let i = 0; i < 200; i += 1) appendMessage(phone, msg(`h${i}`, i, `history message ${i} `.repeat(5)));
  Y.applyUpdate(tablet, Y.encodeStateAsUpdate(phone));
  const fullSize = Y.encodeStateAsUpdate(phone).length;

  // Each side writes one message while apart.
  appendMessage(phone, msg('p1', 1000, 'from phone'));
  appendMessage(tablet, msg('t1', 1001, 'from tablet'));

  const [pc, tc] = countingPair();
  new PeerSync({ doc: phone, channel: pc });
  new PeerSync({ doc: tablet, channel: tc });
  pc.open();
  tc.open();

  assert.deepEqual(bodies(phone), bodies(tablet));
  assert.equal(bodies(phone).includes('from tablet'), true);
  // Each side sent one vector and one diff. Neither sent the full history.
  assert.ok(pc.bytesSent < fullSize / 10, `phone sent ${pc.bytesSent} bytes, full state is ${fullSize}`);
  assert.ok(tc.bytesSent < fullSize / 10, `tablet sent ${tc.bytesSent} bytes, full state is ${fullSize}`);
});

test('a vector lost before the other side listens is recovered by its own announce', () => {
  const a = new Y.Doc();
  const b = new Y.Doc();
  appendMessage(a, msg('a1', 1, 'written on a'));
  appendMessage(b, msg('b1', 2, 'written on b'));
  const [ac, bc] = countingPair();
  new PeerSync({ doc: a, channel: ac });
  new PeerSync({ doc: b, channel: bc });

  // A opens first and its announce is lost: B is not listening yet.
  ac.dropping = true;
  ac.open();
  ac.dropping = false;
  // B opens and announces. A answers with what B lacks and with its own vector, so B sends A what A lacks.
  bc.open();

  assert.deepEqual(bodies(a), ['written on a', 'written on b']);
  assert.deepEqual(bodies(b), ['written on a', 'written on b']);
});

test('live edits after the link is up still flow as updates', () => {
  const a = new Y.Doc();
  const b = new Y.Doc();
  const [ac, bc] = countingPair();
  new PeerSync({ doc: a, channel: ac });
  new PeerSync({ doc: b, channel: bc });
  ac.open();
  bc.open();

  appendMessage(a, msg('live1', 5, 'typed after connect'));
  assert.deepEqual(bodies(b), ['typed after connect']);
});
