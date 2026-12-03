import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { PeerSync } from '../src/lib/sync/peer-sync.js';
import { appendMessage, snapshot } from '../src/lib/chat/doc.js';

// Two ends of a data channel. send() delivers to the other end's onmessage, as a real channel would.
function channelPair() {
  const a = new FakeChannel();
  const b = new FakeChannel();
  a.peer = b;
  b.peer = a;
  return [a, b];
}

class FakeChannel {
  constructor() {
    this.readyState = 'connecting';
    this.peer = null;
    this.onopen = null;
    this.onmessage = null;
    this.onclose = null;
  }

  send(data) {
    if (this.readyState !== 'open') throw new Error('channel not open');
    const copy = new Uint8Array(data).slice();
    this.peer.onmessage({ data: copy.buffer });
  }

  // A real channel is open on both ends before either end hears from the other. Mark both ends open first.
  open() {
    this.readyState = 'open';
    if (this.peer) this.peer.readyState = 'open';
    this.onopen?.();
  }
}

function msg(id, ts, body) {
  return { id, room: 'room_general', author: 'aa', authorName: 'Mum', ts, body, replyTo: null };
}

function bodies(doc) {
  return snapshot(doc, 'nobody').map((m) => m.body);
}

test('two devices that wrote apart converge when the channel opens', () => {
  const phone = new Y.Doc();
  const tablet = new Y.Doc();
  appendMessage(phone, msg('p1', 1, 'from phone'));
  appendMessage(tablet, msg('t1', 2, 'from tablet'));

  const [pc, tc] = channelPair();
  new PeerSync({ doc: phone, channel: pc });
  new PeerSync({ doc: tablet, channel: tc });
  pc.open();
  tc.open();

  assert.deepEqual(bodies(phone), ['from phone', 'from tablet']);
  assert.deepEqual(bodies(tablet), ['from phone', 'from tablet']);
});

test('edits after the channel opens are forwarded live, once each', () => {
  const phone = new Y.Doc();
  const tablet = new Y.Doc();
  const [pc, tc] = channelPair();
  new PeerSync({ doc: phone, channel: pc });
  new PeerSync({ doc: tablet, channel: tc });
  pc.open();
  tc.open();

  appendMessage(phone, msg('p1', 1, 'live'));
  assert.deepEqual(bodies(tablet), ['live']);
  assert.deepEqual(bodies(phone), ['live']);
});

test('remote edits are not echoed back to the sender', () => {
  const phone = new Y.Doc();
  const tablet = new Y.Doc();
  const [pc, tc] = channelPair();
  let sentFromTablet = 0;
  const realSend = tc.send.bind(tc);
  tc.send = (data) => {
    sentFromTablet += 1;
    realSend(data);
  };
  new PeerSync({ doc: phone, channel: pc });
  new PeerSync({ doc: tablet, channel: tc });
  pc.open();
  tc.open();
  const afterOpen = sentFromTablet;

  appendMessage(phone, msg('p1', 1, 'once'));
  // The tablet received the update and applied it with origin 'remote'. It must not send it again.
  assert.equal(sentFromTablet, afterOpen);
  assert.deepEqual(bodies(tablet), ['once']);
});

test('a closed channel stops forwarding and reports the change', () => {
  const doc = new Y.Doc();
  const [pc, far] = channelPair();
  far.onmessage = () => {};
  const states = [];
  const sync = new PeerSync({ doc, channel: pc, onChange: (s) => states.push(s.open) });
  pc.open();
  pc.onclose?.();
  assert.equal(sync.open, false);
  assert.deepEqual(states, [true, false]);
  let sent = 0;
  pc.send = () => {
    sent += 1;
  };
  appendMessage(doc, msg('x', 1, 'not sent'));
  assert.equal(sent, 0);
});
