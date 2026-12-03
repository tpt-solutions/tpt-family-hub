// End-to-end protocol test: starts the built tpt-cortex binary and talks to it over real WebSockets.
// Run after `cargo build -p tpt-cortex`:  node --test cortex/tests/
// Uses only Node 22 built-ins (global WebSocket and fetch).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createHmac } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const exe = join(here, '..', '..', 'target', 'debug', process.platform === 'win32' ? 'tpt-cortex.exe' : 'tpt-cortex');
const PORT = 19911 + Math.floor(Math.random() * 500);
const base = `http://127.0.0.1:${PORT}`;
const wsUrl = `ws://127.0.0.1:${PORT}/ws`;

let proc;
let dir;

before(async () => {
  assert.ok(existsSync(exe), `build the daemon first: cargo build -p tpt-cortex (missing ${exe})`);
  dir = mkdtempSync(join(tmpdir(), 'tpt-cortex-test-'));
  proc = spawn(exe, [], {
    env: {
      ...process.env,
      TPT_PORT: String(PORT),
      TPT_DB: join(dir, 'cortex.sqlite3'),
      TPT_OPTIONS: join(dir, 'no-options.json'),
      WASABI_ACCESS_KEY: 'AKIATESTONLY',
      WASABI_SECRET_KEY: 'test-secret-not-real',
      WASABI_BUCKET: 'family-test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await waitForHealth();
});

after(async () => {
  if (proc && proc.exitCode === null) {
    // Wait for the daemon to exit before deleting its database; Windows keeps the file locked until then.
    const exited = new Promise((resolve) => proc.once('exit', resolve));
    proc.kill();
    await exited;
  }
  if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

async function waitForHealth() {
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('tpt-cortex did not start');
}

/** A device connection with a queue of incoming messages. */
function connect() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const inbox = [];
    const waiters = [];
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      const w = waiters.findIndex((x) => x.match(msg));
      if (w >= 0) {
        waiters.splice(w, 1)[0].resolve(msg);
      } else {
        inbox.push(msg);
      }
    };
    ws.onopen = () =>
      resolve({
        ws,
        send: (obj) => ws.send(JSON.stringify(obj)),
        next: (match = () => true, timeout = 2000) =>
          new Promise((res, rej) => {
            const idx = inbox.findIndex(match);
            if (idx >= 0) return res(inbox.splice(idx, 1)[0]);
            const timer = setTimeout(() => rej(new Error('timed out waiting for message')), timeout);
            waiters.push({
              match,
              resolve: (m) => {
                clearTimeout(timer);
                res(m);
              },
            });
          }),
        close: () => ws.close(),
      });
    ws.onerror = () => reject(new Error('websocket error'));
  });
}

test('create returns a six-digit code', async () => {
  const mum = await connect();
  mum.send({ op: 'create', device: 'mum' });
  const created = await mum.next((m) => m.op === 'created');
  assert.match(created.code, /^\d{6}$/);
  mum.close();
});

test('a second device joins with the code and the first is told', async () => {
  const mum = await connect();
  mum.send({ op: 'create', device: 'mum-phone' });
  const { code } = await mum.next((m) => m.op === 'created');

  const dad = await connect();
  dad.send({ op: 'join', code, device: 'dad-phone' });
  const joined = await dad.next((m) => m.op === 'joined');
  assert.deepEqual(joined.peers, ['mum-phone']);

  const notice = await mum.next((m) => m.op === 'peer-joined');
  assert.equal(notice.device, 'dad-phone');
  mum.close();
  dad.close();
});

test('signals reach a connected peer directly', async () => {
  const a = await connect();
  a.send({ op: 'create', device: 'alice' });
  const { code } = await a.next((m) => m.op === 'created');
  const b = await connect();
  b.send({ op: 'join', code, device: 'bob' });
  await b.next((m) => m.op === 'joined');

  a.send({ op: 'signal', to: 'bob', payload: 'offer-blob' });
  assert.equal((await a.next((m) => m.op === 'sent')).to, 'bob');
  const got = await b.next((m) => m.op === 'signal');
  assert.equal(got.from, 'alice');
  assert.equal(got.payload, 'offer-blob');
  a.close();
  b.close();
});

test('signals to an offline peer are queued, delivered on join, and removed on ack', async () => {
  const a = await connect();
  a.send({ op: 'create', device: 'alice-q' });
  const { code } = await a.next((m) => m.op === 'created');

  // The recipient must be a room member before mail can be addressed to them. Admit, then disconnect.
  const kid1 = await connect();
  kid1.send({ op: 'join', code, device: 'kid-q' });
  await kid1.next((m) => m.op === 'joined');
  kid1.close();
  await new Promise((r) => setTimeout(r, 100));

  a.send({ op: 'signal', to: 'kid-q', payload: 'pick up kids at 3' });
  assert.equal((await a.next((m) => m.op === 'queued')).to, 'kid-q');

  const kid2 = await connect();
  kid2.send({ op: 'join', code, device: 'kid-q' });
  await kid2.next((m) => m.op === 'joined');
  const mail = await kid2.next((m) => m.op === 'signal');
  assert.equal(mail.payload, 'pick up kids at 3');
  assert.equal(mail.from, 'alice-q');

  kid2.send({ op: 'ack', ids: [mail.id] });
  assert.deepEqual(await kid2.next((m) => m.op === 'acked'), { op: 'acked', count: 1 });
  kid2.close();
  a.close();
});

test('signalling to a device outside the room is refused', async () => {
  const a = await connect();
  a.send({ op: 'create', device: 'alice-x' });
  await a.next((m) => m.op === 'created');
  a.send({ op: 'signal', to: 'stranger', payload: 'hi' });
  const reply = await a.next((m) => m.op === 'error');
  assert.match(reply.reason, /not in this room/);
  a.close();
});

test('bad frames get an error reply and the connection stays open', async () => {
  const a = await connect();
  a.send({ op: 'nonsense' });
  assert.match((await a.next((m) => m.op === 'error')).reason, /bad message/);
  a.send({ op: 'create', device: 'still-here' });
  assert.equal((await a.next((m) => m.op === 'created')).op, 'created');
  a.close();
});

// A presign request is authorised by a proof made with the room code (rooms.rs, presign_proof).
function presignUrl(code, device, method, key, extra = '') {
  const ts = Math.floor(Date.now() / 1000);
  const proof = createHmac('sha256', code).update(['tpt-presign-v1', device, method.toLowerCase(), key, ts].join('\n')).digest('hex');
  return `${base}/api/presign?room=${code}&device=${device}&method=${method}&key=${key}&ts=${ts}&proof=${proof}${extra}`;
}

test('presign: members with a proof get a URL; non-members and bad proofs are refused', async () => {
  const a = await connect();
  a.send({ op: 'create', device: 'uploader' });
  const { code } = await a.next((m) => m.op === 'created');

  const member = await fetch(presignUrl(code, 'uploader', 'PUT', 'photos/a.webp'));
  assert.equal(member.status, 200);
  const body = await member.json();
  assert.match(body.url, /^https:\/\/family-test\.s3\.us-east-1\.wasabisys\.com\/photos\/a\.webp\?/);
  assert.match(body.url, /X-Amz-Signature=[0-9a-f]{64}$/);
  assert.ok(!body.url.includes('test-secret-not-real'), 'the secret must never appear in a URL');

  const outsider = await fetch(presignUrl(code, 'nobody', 'GET', 'photos/a.webp'));
  assert.equal(outsider.status, 403);

  // The device id alone is not enough: a proof made with a guessed code is refused.
  const guessedTs = Math.floor(Date.now() / 1000);
  const guessed = createHmac('sha256', '000000').update(['tpt-presign-v1', 'uploader', 'put', 'photos/a.webp', guessedTs].join('\n')).digest('hex');
  const forged = await fetch(`${base}/api/presign?room=${code}&device=uploader&method=PUT&key=photos/a.webp&ts=${guessedTs}&proof=${guessed}`);
  assert.equal(forged.status, 403);

  const tooLong = await fetch(presignUrl(code, 'uploader', 'GET', 'a', '&expires=999999'));
  assert.equal(tooLong.status, 400);
  a.close();
});

// Last: every local connection shares one client address, so this test rate-limits the others.
test('a wrong code is refused, and repeated guesses are rate limited', async () => {
  const guesser = await connect();
  let lastReason = '';
  for (let i = 0; i < 6; i++) {
    guesser.send({ op: 'join', code: '000000', device: 'x' });
    const reply = await guesser.next((m) => m.op === 'error');
    lastReason = reply.reason;
  }
  assert.match(lastReason, /too many attempts/);
  guesser.close();
});
