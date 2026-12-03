import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toBase64Url, fromBase64Url, applicationServerKeyBytes } from '../src/lib/push/base64url.js';
import { subscriptionBody, httpBaseFromWs, subscribeForReminders, scheduleRemoteReminder } from '../src/lib/push/subscribe.js';

test('base64url round-trips and uses the URL alphabet with no padding', () => {
  const bytes = Uint8Array.from([251, 255, 191, 0, 1, 2, 3]);
  const text = toBase64Url(bytes);
  assert.equal(text.includes('+'), false);
  assert.equal(text.includes('/'), false);
  assert.equal(text.includes('='), false);
  assert.deepEqual(Array.from(fromBase64Url(text)), Array.from(bytes));
});

test('the RFC 8291 example key decodes to an uncompressed point', () => {
  const key = fromBase64Url('BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4');
  assert.equal(key.length, 65);
  assert.equal(key[0], 0x04);
});

test('invalid base64url is refused', () => {
  assert.throws(() => fromBase64Url('abc+/='), /not base64url/);
});

test('an application server key must be an uncompressed P-256 point', () => {
  const good = new Uint8Array(65).fill(1);
  good[0] = 4;
  assert.equal(applicationServerKeyBytes(toBase64Url(good)).length, 65);
  assert.throws(() => applicationServerKeyBytes(toBase64Url(new Uint8Array(64))), /uncompressed/);
});

test('the subscription body carries the endpoint and keys only', () => {
  const body = subscriptionBody('mum-phone', {
    endpoint: 'https://push.example/send/1',
    expirationTime: null,
    keys: { p256dh: 'pk', auth: 'ak' },
  });
  assert.deepEqual(body, { deviceId: 'mum-phone', endpoint: 'https://push.example/send/1', p256dh: 'pk', auth: 'ak' });
  assert.throws(() => subscriptionBody('x', { endpoint: 'https://a', keys: {} }), /missing/);
});

test('the daemon base URL comes from the WebSocket URL', () => {
  assert.equal(httpBaseFromWs('ws://localhost:9911/ws'), 'http://localhost:9911');
  assert.equal(httpBaseFromWs('wss://hub.example/ws'), 'https://hub.example');
});

test('subscribing registers the browser subscription with the hub, and reuses an existing one', async () => {
  const posts = [];
  const key = new Uint8Array(65).fill(1);
  key[0] = 4;
  const fetchImpl = async (url, init) => {
    if (url.endsWith('/api/push/public-key')) {
      return { ok: true, json: async () => ({ publicKey: toBase64Url(key) }) };
    }
    posts.push({ url, body: JSON.parse(init.body) });
    return { ok: true, status: 204 };
  };
  let subscribed = 0;
  const subscription = { toJSON: () => ({ endpoint: 'https://push.example/x', keys: { p256dh: 'P', auth: 'A' } }) };
  const registration = {
    pushManager: {
      getSubscription: async () => null,
      subscribe: async (opts) => {
        subscribed += 1;
        assert.equal(opts.userVisibleOnly, true);
        assert.equal(opts.applicationServerKey.length, 65);
        return subscription;
      },
    },
  };
  await subscribeForReminders({ registration, base: 'http://hub', deviceId: 'dad', fetchImpl });
  assert.equal(subscribed, 1);
  assert.equal(posts[0].url, 'http://hub/api/push/subscribe');
  assert.deepEqual(Object.keys(posts[0].body).sort(), ['auth', 'deviceId', 'endpoint', 'p256dh']);

  registration.pushManager.getSubscription = async () => subscription;
  await subscribeForReminders({ registration, base: 'http://hub', deviceId: 'dad', fetchImpl });
  assert.equal(subscribed, 1, 'an existing subscription is reused');
});

test('a remote reminder sends only the device, the due time and the tag', async () => {
  let sent;
  const fetchImpl = async (url, init) => {
    sent = { url, body: JSON.parse(init.body) };
    return { ok: true, status: 202 };
  };
  await scheduleRemoteReminder({ base: 'http://hub', deviceId: 'dad', at: 1_700_000_000.9, tag: 'ev-1-2', fetchImpl });
  assert.equal(sent.url, 'http://hub/api/push/schedule');
  assert.deepEqual(sent.body, { deviceId: 'dad', at: 1_700_000_000, tag: 'ev-1-2' });
});

test('a refused request surfaces as an error', async () => {
  const fetchImpl = async () => ({ ok: false, status: 429 });
  await assert.rejects(scheduleRemoteReminder({ base: 'http://hub', deviceId: 'd', at: 1, tag: 't', fetchImpl }), /429/);
});
