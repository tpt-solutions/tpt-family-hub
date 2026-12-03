// Integration test for Web Push reminders (docs/adr/0023-reminders-web-push.md).
// Starts the built tpt-cortex, then checks the HTTP API, and that a due reminder reaches a local
// stand-in push service encrypted (RFC 8291) and signed (VAPID), verified here with Node's own crypto.
// Run after building the daemon:  node --test cortex/tests/push.test.mjs
// Set TPT_CORTEX_EXE to test a binary outside target/debug.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { createECDH, createCipheriv, createDecipheriv, createVerify, hkdfSync, randomBytes } from 'node:crypto';

const here = dirname(fileURLToPath(import.meta.url));
const exe = process.env.TPT_CORTEX_EXE ?? join(here, '..', '..', 'target', 'debug', process.platform === 'win32' ? 'tpt-cortex.exe' : 'tpt-cortex');
const PORT = 21000 + Math.floor(Math.random() * 400);
const PORT_NO_PUSH = PORT + 500;
const base = `http://127.0.0.1:${PORT}`;
const baseNoPush = `http://127.0.0.1:${PORT_NO_PUSH}`;

let proc;
let procNoPush;
let dir;
let vapidPublic;
let pushService;
let pushServicePort;
const received = [];

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const fromB64u = (s) => Buffer.from(s, 'base64url');

function startDaemon(port, env) {
  return spawn(exe, [], {
    env: {
      ...process.env,
      TPT_PORT: String(port),
      TPT_DB: join(dir, `cortex-${port}.sqlite3`),
      TPT_OPTIONS: join(dir, 'no-options.json'),
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function waitForHealth(url) {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${url}/api/health`)).ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`daemon at ${url} did not start`);
}

function stop(p) {
  return new Promise((resolve) => {
    if (!p || p.exitCode !== null) return resolve();
    p.once('exit', resolve);
    p.kill();
  });
}

before(async () => {
  assert.ok(existsSync(exe), `build the daemon first (missing ${exe})`);
  dir = mkdtempSync(join(tmpdir(), 'tpt-push-test-'));
  const generated = execFileSync(exe, ['vapid-generate'], { encoding: 'utf8' });
  const privateKey = generated.match(/TPT_VAPID_PRIVATE=(\S+)/)[1];
  vapidPublic = generated.match(/TPT_VAPID_PUBLIC=(\S+)/)[1];

  // Stand-in push service: records each delivery, answers 201.
  pushService = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      received.push({ path: req.url, headers: req.headers, body: Buffer.concat(chunks) });
      res.writeHead(201);
      res.end();
    });
  });
  await new Promise((r) => pushService.listen(0, '127.0.0.1', r));
  pushServicePort = pushService.address().port;

  proc = startDaemon(PORT, { TPT_VAPID_PRIVATE: privateKey, TPT_VAPID_PUBLIC: vapidPublic });
  procNoPush = startDaemon(PORT_NO_PUSH, {});
  await Promise.all([waitForHealth(base), waitForHealth(baseNoPush)]);
});

after(async () => {
  await Promise.all([stop(proc), stop(procNoPush)]);
  await new Promise((r) => pushService?.close(r));
  if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

/** A browser-like subscription: P-256 key pair and 16-byte auth secret. */
function browserSubscription(endpoint) {
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  return {
    ua,
    body: {
      endpoint,
      p256dh: b64u(ua.getPublicKey(null, 'uncompressed')),
      auth: b64u(randomBytes(16)),
    },
  };
}

async function post(url, body) {
  return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

test('the public key endpoint returns the configured VAPID public key', async () => {
  const r = await fetch(`${base}/api/push/public-key`);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).publicKey, vapidPublic);
});

test('without a VAPID key configured, push routes answer 503', async () => {
  assert.equal((await fetch(`${baseNoPush}/api/push/public-key`)).status, 503);
  assert.equal((await post(`${baseNoPush}/api/push/subscribe`, {})).status, 503);
});

test('a subscription is accepted, and malformed ones are refused', async () => {
  const sub = browserSubscription(`http://127.0.0.1:${pushServicePort}/x`);
  const ok = await post(`${base}/api/push/subscribe`, { deviceId: 'mum-phone', ...sub.body });
  assert.equal(ok.status, 204);

  const badKey = await post(`${base}/api/push/subscribe`, { deviceId: 'mum-phone', ...sub.body, p256dh: b64u(randomBytes(65)) });
  assert.equal(badKey.status, 400);
  const badAuth = await post(`${base}/api/push/subscribe`, { deviceId: 'mum-phone', ...sub.body, auth: b64u(randomBytes(3)) });
  assert.equal(badAuth.status, 400);
  const badDevice = await post(`${base}/api/push/subscribe`, { deviceId: '../etc', ...sub.body });
  assert.equal(badDevice.status, 400);
  const notJson = await fetch(`${base}/api/push/subscribe`, { method: 'POST', body: 'nope' });
  assert.equal(notJson.status, 400);
});

test('a reminder needs a subscription, and carries only a tag', async () => {
  const none = await post(`${base}/api/push/schedule`, { deviceId: 'nobody', at: Math.floor(Date.now() / 1000) + 3600, tag: 'evt-1' });
  assert.equal(none.status, 404);

  const soon = Math.floor(Date.now() / 1000) + 3600;
  // A title smuggled into the request is ignored: the daemon keeps only the tag.
  const ok = await post(`${base}/api/push/schedule`, { deviceId: 'mum-phone', at: soon, tag: 'evt-1', title: 'Dentist 9am' });
  assert.equal(ok.status, 202);
  assert.doesNotMatch(await ok.text(), /Dentist/);

  const tooFar = await post(`${base}/api/push/schedule`, { deviceId: 'mum-phone', at: soon + 60 * 86400, tag: 'evt-2' });
  assert.equal(tooFar.status, 400);
  const badTag = await post(`${base}/api/push/schedule`, { deviceId: 'mum-phone', at: soon, tag: 'has spaces and ;' });
  assert.equal(badTag.status, 400);
});

test('a due reminder is delivered, encrypted and signed, to the subscription endpoint', async () => {
  const sub = browserSubscription(`http://127.0.0.1:${pushServicePort}/send/abc`);
  assert.equal((await post(`${base}/api/push/subscribe`, { deviceId: 'dad-phone', ...sub.body })).status, 204);
  const due = Math.floor(Date.now() / 1000) + 1;
  assert.equal((await post(`${base}/api/push/schedule`, { deviceId: 'dad-phone', at: due, tag: 'bins-1' })).status, 202);

  // The scheduler runs every 30 seconds, starting immediately; wait for the delivery.
  const deadline = Date.now() + 60_000;
  let delivery;
  while (Date.now() < deadline && !delivery) {
    delivery = received.find((r) => r.path === '/send/abc');
    if (!delivery) await new Promise((r) => setTimeout(r, 500));
  }
  assert.ok(delivery, 'the push service received the reminder');

  // VAPID: the Authorization header is a JWT signed with the server's key.
  const auth = delivery.headers.authorization;
  assert.match(auth, /^vapid t=[^,]+, k=/);
  const [, token, keyPart] = auth.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(keyPart, vapidPublic);
  const [h, p, s] = token.split('.');
  assert.equal(JSON.parse(fromB64u(h)).alg, 'ES256');
  const claims = JSON.parse(fromB64u(p));
  assert.equal(claims.aud, `http://127.0.0.1:${pushServicePort}`);
  assert.ok(claims.exp > Date.now() / 1000, 'token not yet expired');
  assert.ok(claims.exp - Date.now() / 1000 <= 24 * 3600 + 5, 'at most 24 hours');
  const spki = Buffer.concat([
    Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex'),
    fromB64u(vapidPublic),
  ]);
  const pem = `-----BEGIN PUBLIC KEY-----\n${spki.toString('base64')}\n-----END PUBLIC KEY-----`;
  const verified = createVerify('SHA256').update(`${h}.${p}`).verify({ key: pem, dsaEncoding: 'ieee-p1363' }, fromB64u(s));
  assert.ok(verified, 'VAPID signature verifies with the public key');

  // RFC 8291 / RFC 8188: decrypt with the browser's private key and auth secret.
  assert.equal(delivery.headers['content-encoding'], 'aes128gcm');
  const body = delivery.body;
  const salt = body.subarray(0, 16);
  const idLen = body[20];
  const asPublic = body.subarray(21, 21 + idLen);
  const ciphertext = body.subarray(21 + idLen);
  const authSecret = fromB64u(sub.body.auth);
  const shared = sub.ua.computeSecret(asPublic);
  const uaPublic = sub.ua.getPublicKey(null, 'uncompressed');
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', shared, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
  const padded = Buffer.concat([decipher.update(ciphertext.subarray(0, ciphertext.length - 16)), decipher.final()]);
  assert.equal(padded[padded.length - 1], 0x02, 'final-record delimiter');
  const message = JSON.parse(padded.subarray(0, padded.length - 1).toString('utf8'));
  assert.equal(message.body, 'You have something coming up');
  assert.equal(message.tag, 'bins-1');
  assert.equal(message.title, 'tpt-family-hub');
  assert.ok(!JSON.stringify(message).includes('Dentist'), 'no event detail reaches the device payload');
});

test('a device that scheduled too often is rate limited', async () => {
  // Earlier tests used a handful of requests from this address. Keep going until the limit answers.
  let limited = false;
  for (let i = 0; i < 40 && !limited; i++) {
    const r = await post(`${base}/api/push/schedule`, { deviceId: 'mum-phone', at: Math.floor(Date.now() / 1000) + 3600, tag: `t${i}` });
    if (r.status === 429) limited = true;
  }
  assert.ok(limited, 'requests beyond the per-minute limit are refused');
});
