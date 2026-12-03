import { test } from 'node:test';
import assert from 'node:assert/strict';
import { probe, detectMode } from '../src/lib/env/detect.js';
import { resolveMode, readOverride, writeOverride, parseLanHosts, createStore } from '../src/lib/env/mode.js';

// A WebSocket stand-in. `behaviour` decides what happens after construction.
function fakeSocketFactory(behaviour) {
  return class FakeSocket {
    constructor(url) {
      this.url = url;
      this.closed = false;
      const action = behaviour[url] ?? 'timeout';
      setTimeout(() => {
        if (action === 'open') this.onopen?.();
        if (action === 'error') this.onerror?.();
      }, 5);
    }
    close() {
      this.closed = true;
    }
  };
}

test('probe reports ok when the socket opens in time', async () => {
  const WebSocketImpl = fakeSocketFactory({ 'ws://ha:9911': 'open' });
  const result = await probe('ws://ha:9911', { timeoutMs: 500, WebSocketImpl });
  assert.equal(result.ok, true);
  assert.equal(result.url, 'ws://ha:9911');
});

test('probe times out when nothing answers', async () => {
  const WebSocketImpl = fakeSocketFactory({});
  const result = await probe('ws://ha:9911', { timeoutMs: 30, WebSocketImpl });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'timeout');
});

test('probe reports connection errors without waiting for the timeout', async () => {
  const WebSocketImpl = fakeSocketFactory({ 'ws://x:9911': 'error' });
  const started = Date.now();
  const result = await probe('ws://x:9911', { timeoutMs: 5000, WebSocketImpl });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'connection error');
  assert.ok(Date.now() - started < 1000);
});

test('probe handles a constructor that throws (bad URL)', async () => {
  const WebSocketImpl = class {
    constructor() {
      throw new Error('bad url');
    }
  };
  const result = await probe('nope', { timeoutMs: 50, WebSocketImpl });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'bad url');
});

test('detectMode enters Hub Mode with the first reachable candidate', async () => {
  const WebSocketImpl = fakeSocketFactory({
    'ws://localhost:9911': 'error',
    'ws://homeassistant.local:9911': 'open',
  });
  const d = await detectMode({
    candidates: ['ws://localhost:9911', 'ws://homeassistant.local:9911'],
    timeoutMs: 200,
    WebSocketImpl,
  });
  assert.equal(d.mode, 'hub');
  assert.equal(d.endpoint, 'ws://homeassistant.local:9911');
  assert.equal(d.probes.length, 2);
});

test('detectMode falls back to P2P when every candidate fails', async () => {
  const d = await detectMode({
    candidates: ['ws://localhost:9911'],
    timeoutMs: 20,
    WebSocketImpl: fakeSocketFactory({}),
  });
  assert.equal(d.mode, 'p2p');
  assert.equal(d.endpoint, null);
});

test('resolveMode: detection is used when there is no override', () => {
  const r = resolveMode({ mode: 'hub', endpoint: 'ws://a' }, 'auto');
  assert.deepEqual(r, { mode: 'hub', endpoint: 'ws://a', source: 'detected' });
});

test('resolveMode: override p2p wins over a detected hub', () => {
  const r = resolveMode({ mode: 'hub', endpoint: 'ws://a' }, 'p2p');
  assert.deepEqual(r, { mode: 'p2p', endpoint: null, source: 'override' });
});

test('resolveMode: override hub keeps the detected endpoint when there is one', () => {
  const r = resolveMode({ mode: 'p2p', endpoint: null }, 'hub');
  assert.equal(r.mode, 'hub');
  assert.equal(r.source, 'override');
});

test('override is stored, read back, and cleared on auto', () => {
  const store = new Map();
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  assert.equal(readOverride(storage), 'auto');
  writeOverride('hub', storage);
  assert.equal(readOverride(storage), 'hub');
  writeOverride('auto', storage);
  assert.equal(store.size, 0);
});

test('readOverride ignores garbage values', () => {
  const storage = { getItem: () => 'banana' };
  assert.equal(readOverride(storage), 'auto');
});

test('writeOverride rejects unknown values', () => {
  assert.throws(() => writeOverride('turbo', null), /Unknown mode override/);
});

test('parseLanHosts adds scheme and port and trims whitespace', () => {
  assert.deepEqual(parseLanHosts(' homeassistant.local , 192.168.1.20 ,'), [
    'ws://homeassistant.local:9911/ws',
    'ws://192.168.1.20:9911/ws',
  ]);
  assert.deepEqual(parseLanHosts('wss://ha.example:443'), ['wss://ha.example:443']);
  assert.deepEqual(parseLanHosts(''), []);
});

test('createStore notifies subscribers and supports unsubscribe', () => {
  const s = createStore('a');
  const seen = [];
  const unsub = s.subscribe((v) => seen.push(v));
  s.set('b');
  unsub();
  s.set('c');
  assert.deepEqual(seen, ['a', 'b']);
  assert.equal(s.get(), 'c');
});
