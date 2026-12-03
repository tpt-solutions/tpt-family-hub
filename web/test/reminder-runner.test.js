import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { createEvent } from '../src/lib/calendar/doc.js';
import { startReminders, PUSH_FLAG_KEY } from '../src/lib/reminder-runner.js';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const NOW = Date.UTC(2026, 11, 9, 12);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)) };
}

function fakeFetch(calls) {
  return async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({}) };
  };
}

const granted = { permission: 'granted' };

test('in Hub Mode with push allowed, the hub gets a fire time and tag, never the title', async () => {
  const doc = new Y.Doc();
  createEvent(doc, { id: 'dent', title: 'Dentist for Sam', start: NOW + HOUR, end: NOW + 2 * HOUR, by: 'Mum' });
  const calls = [];
  const stop = startReminders({
    doc,
    deviceId: 'dev1',
    mode: 'hub',
    endpoint: 'ws://192.168.1.5:9911/ws',
    storage: memoryStorage({ [PUSH_FLAG_KEY]: '1' }),
    NotificationImpl: granted,
    fetchImpl: fakeFetch(calls),
    now: () => NOW,
    recheckMs: 60 * 60 * 1000,
  });
  await wait(20);
  stop();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://192.168.1.5:9911/api/push/schedule');
  assert.equal(calls[0].body.deviceId, 'dev1');
  assert.equal(calls[0].body.at, Math.floor((NOW + HOUR - 10 * MIN) / 1000));
  assert.ok(calls[0].body.tag.startsWith('ev-dent-'));
  assert.equal(JSON.stringify(calls[0]).includes('Dentist'), false);
});

test('nothing is sent to the hub before push is allowed on this device', async () => {
  const doc = new Y.Doc();
  createEvent(doc, { id: 'dent', title: 'Dentist', start: NOW + HOUR, end: NOW + 2 * HOUR, by: 'Mum' });
  const calls = [];
  const stop = startReminders({
    doc,
    deviceId: 'dev1',
    mode: 'hub',
    endpoint: 'ws://192.168.1.5:9911/ws',
    storage: memoryStorage(),
    NotificationImpl: granted,
    fetchImpl: fakeFetch(calls),
    now: () => NOW,
    recheckMs: 60 * 60 * 1000,
  });
  await wait(20);
  stop();
  assert.equal(calls.length, 0);
});

test('in P2P Mode nothing is sent to a hub, even if push was allowed earlier', async () => {
  const doc = new Y.Doc();
  createEvent(doc, { id: 'dent', title: 'Dentist', start: NOW + HOUR, end: NOW + 2 * HOUR, by: 'Mum' });
  const calls = [];
  const stop = startReminders({
    doc,
    deviceId: 'dev1',
    mode: 'p2p',
    endpoint: null,
    storage: memoryStorage({ [PUSH_FLAG_KEY]: '1' }),
    NotificationImpl: granted,
    fetchImpl: fakeFetch(calls),
    now: () => NOW,
    recheckMs: 60 * 60 * 1000,
  });
  await wait(20);
  stop();
  assert.equal(calls.length, 0);
});

test('a failed send is retried on the next refresh', async () => {
  const doc = new Y.Doc();
  createEvent(doc, { id: 'dent', title: 'Dentist', start: NOW + HOUR, end: NOW + 2 * HOUR, by: 'Mum' });
  const calls = [];
  let fail = true;
  const fetchImpl = async (url, init) => {
    calls.push(JSON.parse(init.body));
    if (fail) throw new TypeError('network down');
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const stop = startReminders({
    doc,
    deviceId: 'dev1',
    mode: 'hub',
    endpoint: 'ws://192.168.1.5:9911/ws',
    storage: memoryStorage({ [PUSH_FLAG_KEY]: '1' }),
    NotificationImpl: granted,
    fetchImpl,
    now: () => NOW,
    recheckMs: 60 * 60 * 1000,
  });
  await wait(20);
  fail = false;
  // An edit to the document triggers a refresh after the debounce.
  doc.getMap('app').set('touch', 1);
  await wait(1200);
  stop();
  assert.equal(calls.length, 2);
});
