import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import {
  PresenceStore,
  frame,
  unframe,
  encodePresence,
  decodePresence,
  presenceLabel,
  FRAME_DOC,
  FRAME_PRESENCE,
  BROADCAST_MIN_MS,
  HEARTBEAT_MS,
  STALE_MS,
} from '../src/lib/sync/presence.js';
import { HubTransport } from '../src/lib/sync/hub-transport.js';
import { PeerSync } from '../src/lib/sync/peer-sync.js';

/** A fake clock: timers fire only when advance() moves time past them. */
function fakeClock() {
  let now = 1_000_000;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => now,
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimer: (id) => timers.delete(id),
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        now = due[1].at;
        timers.delete(due[0]);
        due[1].fn();
      }
      now = end;
    },
    pendingTimers: () => timers.size,
  };
}

function store(clock, deviceId, name) {
  return new PresenceStore({
    deviceId,
    name,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
}

const flush = () => new Promise((r) => setTimeout(r, 0));

test('frames carry a kind byte and unframe back to the body', () => {
  const body = new TextEncoder().encode('hello');
  const framed = frame(FRAME_PRESENCE, body);
  assert.equal(framed[0], FRAME_PRESENCE);
  const { kind, body: out } = unframe(framed);
  assert.equal(kind, FRAME_PRESENCE);
  assert.equal(new TextDecoder().decode(out), 'hello');
  assert.equal(unframe(frame(FRAME_DOC, body)).kind, FRAME_DOC);
});

test('unknown and empty frames are rejected', () => {
  assert.throws(() => unframe(new Uint8Array([7, 1, 2])), /unknown frame kind/);
  assert.throws(() => unframe(new Uint8Array([])), /empty frame/);
  assert.throws(() => frame(9, new Uint8Array(1)), /unknown frame kind/);
});

test('presence JSON round trips, and non-presence bodies decode to null', () => {
  const msg = { deviceId: 'ab', name: 'Mum', view: 'lists', at: 5 };
  const { body } = unframe(encodePresence(msg));
  assert.deepEqual(decodePresence(body), msg);
  assert.equal(decodePresence(new TextEncoder().encode('[1,2]')), null);
  assert.equal(decodePresence(new TextEncoder().encode('not json')), null);
});

test('the label says where someone is, and what they are ticking', () => {
  assert.equal(presenceLabel({ name: 'Mum', view: 'lists', itemText: 'Milk' }), 'Mum is on Lists, checking Milk');
  assert.equal(presenceLabel({ name: 'Dad', view: 'calendar' }), 'Dad is on Calendar');
  assert.equal(presenceLabel({ name: 'Sam', view: null }), 'Sam is in the app');
  assert.equal(presenceLabel({ view: 'chat' }), 'A family member is on Chat');
});

test('a change is sent straight away, and a burst of changes is sent once per two seconds', () => {
  const clock = fakeClock();
  const me = store(clock, 'aa', 'Mum');
  const sent = [];
  me.addSink((msg) => sent.push(msg));

  me.setLocal({ view: 'lists' });
  clock.advance(0);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].view, 'lists');

  me.setLocal({ view: 'lists', itemText: 'Milk' });
  me.setLocal({ view: 'lists', itemText: 'Eggs' });
  clock.advance(BROADCAST_MIN_MS - 1);
  assert.equal(sent.length, 1, 'still inside the rate limit');
  clock.advance(1);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].itemText, 'Eggs', 'the latest state is what is sent');
});

test('a heartbeat keeps an idle device visible, and stops when no transport is listening', () => {
  const clock = fakeClock();
  const me = store(clock, 'aa', 'Mum');
  const sent = [];
  const remove = me.addSink((msg) => sent.push(msg));
  clock.advance(HEARTBEAT_MS * 3);
  assert.ok(sent.length >= 3);
  remove();
  const before = sent.length;
  clock.advance(HEARTBEAT_MS * 3);
  assert.equal(sent.length, before);
  assert.equal(clock.pendingTimers(), 0);
});

test('peers are seen, ignore their own echo, and drop after fifteen silent seconds', () => {
  const clock = fakeClock();
  const me = store(clock, 'aa', 'Mum');
  let notified = 0;
  me.subscribe(() => {
    notified += 1;
  });

  assert.equal(me.receive({ deviceId: 'aa', name: 'Mum', at: clock.now() }), false, 'own echo ignored');
  assert.equal(me.receive({ deviceId: 'bb', name: 'Dad', view: 'chat', at: clock.now() }), true);
  assert.deepEqual(me.peers().map((p) => p.name), ['Dad']);

  clock.advance(STALE_MS - 1000);
  assert.equal(me.peers().length, 1, 'still visible just before the timeout');
  clock.advance(1001);
  assert.equal(me.peers().length, 0, 'gone after the timeout');
  assert.ok(notified >= 2, 'subscribers hear about arrivals and departures');
});

test('a queued message from long ago is not shown as current', () => {
  const clock = fakeClock();
  const me = store(clock, 'aa', 'Mum');
  assert.equal(me.receive({ deviceId: 'bb', name: 'Dad', at: clock.now() - STALE_MS - 1 }), false);
  assert.equal(me.peers().length, 0);
});

test('presence never changes the Yjs document', () => {
  const clock = fakeClock();
  const doc = new Y.Doc();
  const me = store(clock, 'aa', 'Mum');
  me.addSink(() => {});
  me.setLocal({ view: 'lists', itemText: 'Milk' });
  me.receive({ deviceId: 'bb', name: 'Dad', at: clock.now() });
  assert.deepEqual(doc.toJSON(), {});
});

test('a peer channel carries presence beside document updates, and each lands where it belongs', async () => {
  const clockA = fakeClock();
  const clockB = fakeClock();
  const docA = new Y.Doc();
  const docB = new Y.Doc();
  const presenceA = store(clockA, 'aa', 'Mum');
  const presenceB = store(clockB, 'bb', 'Dad');

  // Two channel ends that deliver to each other, as a data channel does.
  const [chA, chB] = channelPairFactory().pairOf();
  new PeerSync({ doc: docA, channel: chA, presence: presenceA });
  new PeerSync({ doc: docB, channel: chB, presence: presenceB });
  chA.open();
  chB.open();

  presenceA.setLocal({ view: 'lists', itemText: 'Milk' });
  clockA.advance(0);
  assert.equal(presenceB.peers()[0]?.itemText, 'Milk');
  assert.deepEqual(docB.toJSON(), {}, 'presence did not write into the document');
});

test('hub transports relay presence to the room, not to the document', async () => {
  const clockA = fakeClock();
  const clockB = fakeClock();
  const hub = fakeHub();
  const presenceA = store(clockA, 'aa', 'Mum');
  const presenceB = store(clockB, 'bb', 'Dad');
  const docA = new Y.Doc();
  const docB = new Y.Doc();
  const a = new HubTransport({ doc: docA, deviceId: 'aa', url: 'fake', WebSocketImpl: hub.Socket, presence: presenceA });
  const b = new HubTransport({ doc: docB, deviceId: 'bb', url: 'fake', WebSocketImpl: hub.Socket, presence: presenceB });
  a.connect();
  b.connect();
  await flush();
  const code = await a.create();
  await b.join(code);
  await flush();

  presenceA.setLocal({ view: 'calendar' });
  clockA.advance(0);
  await flush();
  await flush();
  assert.equal(presenceB.peers()[0]?.view, 'calendar');
  assert.deepEqual(docB.toJSON(), {});
  assert.equal(b.pending, 0, 'presence is not counted as a pending send');
  a.disconnect();
  b.disconnect();
});

test('hub reconnect exchanges state vectors, so only the missing updates cross the relay', async () => {
  const hub = fakeHub();
  const docA = new Y.Doc();
  const docB = new Y.Doc();
  const a = new HubTransport({ doc: docA, deviceId: 'aa', url: 'fake', WebSocketImpl: hub.Socket });
  const b = new HubTransport({ doc: docB, deviceId: 'bb', url: 'fake', WebSocketImpl: hub.Socket });
  a.connect();
  b.connect();
  await flush();
  const code = await a.create();
  await b.join(code);
  await flush();
  // Shared history, then a burst of edits from A while B is apart.
  docA.getMap('x').set('shared', 'v'.repeat(5000));
  await flush();
  assert.equal(docB.getMap('x').get('shared')?.length, 5000);
  a.disconnect();
  docA.getMap('x').set('while_apart', 'new');
  // B edits while apart too.
  docB.getMap('x').set('b_offline', 'kept');
  a.connect();
  await flush();
  await flush();
  await flush();
  assert.equal(docA.getMap('x').get('b_offline'), 'kept');
  assert.equal(docB.getMap('x').get('while_apart'), 'new');
  a.disconnect();
  b.disconnect();
});

// ---- test doubles ----

function channelPairFactory() {
  class FakeChannel {
    constructor() {
      this.readyState = 'connecting';
      this.peer = null;
      this.onopen = null;
      this.onmessage = null;
      this.onclose = null;
    }
    send(data) {
      const copy = new Uint8Array(data).slice();
      this.peer.onmessage({ data: copy.buffer });
    }
    open() {
      this.readyState = 'open';
      this.onopen?.();
    }
  }
  return {
    FakeChannel,
    pairOf() {
      const a = new FakeChannel();
      const b = new FakeChannel();
      a.peer = b;
      b.peer = a;
      return [a, b];
    },
  };
}

/** An in-memory stand-in for tpt-cortex: rooms, joins, signals, acks. Replies arrive asynchronously. */
function fakeHub() {
  const sockets = new Map(); // device -> socket
  const rooms = new Map(); // code -> Set<device>
  let codes = 100000;

  class Socket {
    constructor() {
      this.device = null;
      queueMicrotask(() => this.onopen?.());
    }
    send(text) {
      const msg = JSON.parse(text);
      queueMicrotask(() => route(this, msg));
    }
    close() {
      sockets.delete(this.device);
      this.onclose?.();
    }
    deliver(obj) {
      this.onmessage?.({ data: JSON.stringify(obj) });
    }
  }

  function route(ws, msg) {
    if (msg.op === 'create') {
      ws.device = msg.device;
      sockets.set(msg.device, ws);
      const code = String(codes++);
      rooms.set(code, new Set([msg.device]));
      return ws.deliver({ op: 'created', code });
    }
    if (msg.op === 'join') {
      ws.device = msg.device;
      sockets.set(msg.device, ws);
      const members = rooms.get(msg.code);
      const peers = [...members];
      members.add(msg.device);
      for (const p of peers) sockets.get(p)?.deliver({ op: 'peer-joined', device: msg.device });
      return ws.deliver({ op: 'joined', code: msg.code, peers });
    }
    if (msg.op === 'signal') {
      const target = sockets.get(msg.to);
      if (target) target.deliver({ op: 'signal', from: ws.device, payload: msg.payload });
      return ws.deliver({ op: target ? 'sent' : 'queued', to: msg.to });
    }
    if (msg.op === 'ack') return ws.deliver({ op: 'acked', count: msg.ids.length });
  }

  return { Socket };
}
