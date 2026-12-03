// Graceful degradation: the daemon dies while two devices are connected, then comes back on the same
// port and database. Checks that local state survives the outage, that both transports report offline
// and then reconnect, and that sync resumes afterwards.
// Run after `cargo build -p tpt-cortex`:  node --test cortex/tests/degrade.test.mjs

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const exe = join(root, 'target', 'debug', process.platform === 'win32' ? 'tpt-cortex.exe' : 'tpt-cortex');
const PORT = 21500 + Math.floor(Math.random() * 400);
const base = `http://127.0.0.1:${PORT}`;
const wsUrl = `ws://127.0.0.1:${PORT}/ws`;

// Yjs is a web dependency, so load it from the web app's node_modules.
const Y = await import(pathToFileURL(join(root, 'web', 'node_modules', 'yjs', 'dist', 'yjs.mjs')).href);
const { HubTransport } = await import(pathToFileURL(join(root, 'web', 'src', 'lib', 'sync', 'hub-transport.js')).href);
const { appendMessage, snapshot } = await import(pathToFileURL(join(root, 'web', 'src', 'lib', 'chat', 'doc.js')).href);

assert.ok(existsSync(exe), `build the daemon first: cargo build -p tpt-cortex (missing ${exe})`);
const dir = mkdtempSync(join(tmpdir(), 'tpt-degrade-'));
const dbPath = join(dir, 'cortex.sqlite3');
let proc = null;

function startDaemon() {
  proc = spawn(exe, [], {
    env: {
      ...process.env,
      TPT_PORT: String(PORT),
      TPT_DB: dbPath,
      TPT_OPTIONS: join(dir, 'no-options.json'),
      WASABI_ACCESS_KEY: 'AKIATESTONLY',
      WASABI_SECRET_KEY: 'test-secret-not-real',
      WASABI_BUCKET: 'family-test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return proc;
}

function stopDaemon() {
  if (!proc || proc.exitCode !== null) return Promise.resolve();
  const exited = new Promise((resolve) => proc.once('exit', resolve));
  proc.kill();
  proc = null;
  return exited;
}

async function waitFor(check, timeoutMs, message) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(message);
}

async function healthy() {
  try {
    return (await fetch(`${base}/api/health`)).ok;
  } catch {
    return false;
  }
}

function newDevice() {
  const doc = new Y.Doc();
  const deviceId = randomBytes(32).toString('hex');
  const transport = new HubTransport({
    doc,
    deviceId,
    url: wsUrl,
    WebSocketImpl: globalThis.WebSocket,
    reconnectMs: 300,
  });
  return { doc, deviceId, transport };
}

const texts = (doc) => snapshot(doc, 'nobody').map((m) => m.body);
const message = (id, author, body, ts) => ({ id, room: 'room_general', author, authorName: 'x', ts, body, replyTo: null });

after(async () => {
  await stopDaemon();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('devices keep local state through a daemon outage, reconnect, and sync again', async () => {
  startDaemon();
  await waitFor(healthy, 10000, 'daemon did not start');

  const a = newDevice();
  const b = newDevice();
  a.transport.connect();
  await waitFor(() => a.transport.state === 'online', 5000, 'a did not connect');
  const code = await a.transport.create();
  b.transport.connect();
  await waitFor(() => b.transport.state === 'online', 5000, 'b did not connect');
  await b.transport.join(code);

  appendMessage(a.doc, message('m1', a.deviceId, 'before the outage', 1));
  await waitFor(() => texts(b.doc).includes('before the outage'), 5000, 'b never got m1');

  // Outage: both devices are connected when the daemon is killed.
  await stopDaemon();
  await waitFor(() => a.transport.state === 'offline' && b.transport.state === 'offline', 5000, 'transports did not report offline');
  assert.deepEqual(texts(a.doc), ['before the outage'], 'a kept its state');
  assert.deepEqual(texts(b.doc), ['before the outage'], 'b kept its state');

  // Written while the hub is down: stays on this device.
  appendMessage(a.doc, message('m2', a.deviceId, 'written during the outage', 2));
  assert.equal(texts(a.doc).length, 2);

  // Recovery: same port, same database file.
  startDaemon();
  await waitFor(healthy, 10000, 'daemon did not restart');
  await waitFor(() => a.transport.state === 'online' && b.transport.state === 'online', 10000, 'transports did not reconnect');

  // Sync after restart. The daemon keeps rooms in memory, so the room may be gone; this is the honest check.
  await waitFor(
    () => texts(b.doc).includes('written during the outage'),
    8000,
    `the outage write never reached b after restart (a: ${JSON.stringify(a.transport.status)}, b: ${JSON.stringify(b.transport.status)})`,
  );
  assert.deepEqual(texts(b.doc), texts(a.doc));

  appendMessage(a.doc, message('m3', a.deviceId, 'after the restart', 3));
  await waitFor(() => texts(b.doc).includes('after the restart'), 5000, 'a message after restart did not reach b');

  a.transport.disconnect();
  b.transport.disconnect();
});
