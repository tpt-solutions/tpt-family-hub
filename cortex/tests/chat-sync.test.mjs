// Integration test: two chat documents synced through the real tpt-cortex daemon, using the web app's HubTransport.
// Covers: state written before a device joins, state written while a device is offline (queued by the
// daemon and acknowledged on delivery), and the sender's pending count returning to zero.
// Run after `cargo build -p tpt-cortex`:  node --test cortex/tests/chat-sync.test.mjs
// Uses Node 22 built-ins (global WebSocket, fetch) and the web app's own modules.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
// Yjs is a web dependency, so load it from the web app's node_modules.
const Y = await import(pathToFileURL(join(root, 'web', 'node_modules', 'yjs', 'dist', 'yjs.mjs')).href);
const exe = join(root, 'target', 'debug', process.platform === 'win32' ? 'tpt-cortex.exe' : 'tpt-cortex');
const PORT = 20411 + Math.floor(Math.random() * 500);
const base = `http://127.0.0.1:${PORT}`;
const wsUrl = `ws://127.0.0.1:${PORT}/ws`;

const { HubTransport } = await import(pathToFileURL(join(root, 'web', 'src', 'lib', 'sync', 'hub-transport.js')).href);
const { appendMessage, snapshot } = await import(pathToFileURL(join(root, 'web', 'src', 'lib', 'chat', 'doc.js')).href);
const lists = await import(pathToFileURL(join(root, 'web', 'src', 'lib', 'lists', 'doc.js')).href);

let proc;
let dir;

before(async () => {
  assert.ok(existsSync(exe), `build the daemon first: cargo build -p tpt-cortex (missing ${exe})`);
  dir = mkdtempSync(join(tmpdir(), 'tpt-chat-sync-'));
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
  await waitFor(async () => {
    try {
      return (await fetch(`${base}/api/health`)).ok;
    } catch {
      return false;
    }
  }, 10000, 'tpt-cortex did not start');
});

after(async () => {
  if (proc && proc.exitCode === null) {
    // Wait for exit before deleting the database; Windows keeps the file locked until then.
    const exited = new Promise((resolve) => proc.once('exit', resolve));
    proc.kill();
    await exited;
  }
  if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

async function waitFor(check, timeoutMs, message) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(message ?? 'condition not met in time');
}

function newDevice(label) {
  const doc = new Y.Doc();
  const deviceId = randomBytes(32).toString('hex');
  const statuses = [];
  const transport = new HubTransport({
    doc,
    deviceId,
    url: wsUrl,
    WebSocketImpl: globalThis.WebSocket,
    reconnectMs: 100000, // no automatic reconnects during the test; the test drives them
    onStatus: (s) => statuses.push(s),
  });
  return { label, doc, deviceId, transport, statuses };
}

function message(id, author, text, ts) {
  return { id, room: 'room_general', author, authorName: author.slice(0, 4), ts, body: text, replyTo: null };
}

function texts(doc) {
  return snapshot(doc, 'nobody').map((m) => m.body);
}

test('a message written before a device joins reaches it when it joins', async () => {
  const a = newDevice('a');
  const b = newDevice('b');
  a.transport.connect();
  await waitFor(() => a.transport.state === 'online', 5000, 'device a did not connect');
  const code = await a.transport.create();
  assert.match(code, /^\d{6}$/);

  appendMessage(a.doc, message('m1', a.deviceId, 'written before b joined', 1));

  b.transport.connect();
  await waitFor(() => b.transport.state === 'online', 5000, 'device b did not connect');
  await b.transport.join(code);

  await waitFor(() => texts(b.doc).includes('written before b joined'), 5000, 'b never received m1');
  assert.deepEqual(texts(b.doc), texts(a.doc));

  a.transport.disconnect();
  b.transport.disconnect();
});

test('a shopping list item added and ticked on one device reaches the other through the hub', async () => {
  const a = newDevice('a');
  const b = newDevice('b');
  a.transport.connect();
  await waitFor(() => a.transport.state === 'online', 5000, 'device a did not connect');
  const code = await a.transport.create();
  lists.createList(a.doc, { id: 'groceries', name: 'Groceries', kind: 'shopping' });
  lists.addItem(a.doc, 'groceries', { id: 'milk', text: 'Milk' });

  b.transport.connect();
  await waitFor(() => b.transport.state === 'online', 5000, 'device b did not connect');
  await b.transport.join(code);
  const itemsOn = (doc) => lists.listsSnapshot(doc).find((l) => l.id === 'groceries')?.items ?? [];
  await waitFor(() => itemsOn(b.doc).length === 1, 5000, 'b never received the list');
  assert.equal(itemsOn(b.doc)[0].category, 'Dairy');

  lists.setDone(b.doc, 'groceries', 'milk', true, { by: 'dad' });
  await waitFor(() => itemsOn(a.doc)[0]?.done === true, 5000, 'a never saw the tick');
  assert.equal(itemsOn(a.doc)[0].doneBy, 'dad');

  a.transport.disconnect();
  b.transport.disconnect();
});

test('a message sent while a device is offline is queued and delivered on rejoin', async () => {
  const a = newDevice('a');
  const b = newDevice('b');
  a.transport.connect();
  await waitFor(() => a.transport.state === 'online', 5000, 'device a did not connect');
  const code = await a.transport.create();

  b.transport.connect();
  await waitFor(() => b.transport.state === 'online', 5000, 'device b did not connect');
  await b.transport.join(code);
  appendMessage(a.doc, message('m1', a.deviceId, 'first', 1));
  await waitFor(() => texts(b.doc).includes('first'), 5000, 'b never received first');

  // b goes offline. a keeps writing; the daemon queues mail for b.
  b.transport.disconnect();
  await waitFor(() => b.transport.state === 'offline', 5000, 'device b did not go offline');
  appendMessage(a.doc, message('m2', a.deviceId, 'sent while b was offline', 2));
  await waitFor(() => a.transport.pending === 0, 5000, 'a still has sends waiting for the daemon');

  // b reconnects. Its transport rejoins the room on open and exchanges state; the queued update arrives and is acknowledged.
  b.transport.connect();
  await waitFor(() => b.transport.state === 'online', 5000, 'device b did not reconnect');

  await waitFor(() => texts(b.doc).includes('sent while b was offline'), 5000, 'queued message never arrived');
  assert.deepEqual(texts(b.doc), texts(a.doc));

  // Delivered once: a second reconnect must not duplicate the message.
  b.transport.disconnect();
  await waitFor(() => b.transport.state === 'offline', 5000, 'device b did not go offline again');
  b.transport.connect();
  await waitFor(() => b.transport.state === 'online', 5000, 'device b did not reconnect the second time');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(snapshot(b.doc, 'nobody').length, 2);

  a.transport.disconnect();
  b.transport.disconnect();
});
