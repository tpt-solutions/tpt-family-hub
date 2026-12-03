import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { openDatabase } from '../src/lib/db/indexeddb.js';
import { FakeIDBFactory } from './fake-indexeddb.js';
import { exportBackup, importBackup, BACKUP_VERSION } from '../src/lib/backup/backup.js';
import { bytesToBase64 } from '../src/lib/chat/dm.js';

const PRIVATE_KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + 3) & 255);

async function metaDb() {
  return openDatabase({ name: 'tpt-backup-test', version: 1, stores: [{ name: 'meta' }], factory: new FakeIDBFactory() });
}

function docWithChat() {
  const doc = new Y.Doc();
  doc.getArray('chat').push([new Y.Map([['body', 'Dinner at six']])]);
  return doc;
}

test('a backup round trips through the fake IndexedDB: document and settings come back, identity does not', async () => {
  const db = await metaDb();
  await db.put('meta', { code: '482913' }, 'hubRoom');
  await db.put('meta', { opens: 4, installedAt: 1 }, 'installed');
  await db.put('meta', { privateKey: PRIVATE_KEY, publicKey: new Uint8Array(32), name: 'Mum' }, 'identity');

  const text = await exportBackup({ doc: docWithChat(), db, now: Date.UTC(2026, 11, 4) });
  assert.equal(text.includes(bytesToBase64(PRIVATE_KEY)), false, 'the private key is not in the file');

  const restored = importBackup(text);
  const doc = new Y.Doc();
  Y.applyUpdate(doc, restored.update);
  assert.equal(doc.getArray('chat').get(0).get('body'), 'Dinner at six');
  assert.deepEqual(restored.meta.map((r) => r.key).sort(), ['hubRoom', 'installed']);
  assert.deepEqual(restored.meta.find((r) => r.key === 'hubRoom').value, { code: '482913' });
  assert.equal(restored.exportedAt, '2026-12-04T00:00:00.000Z');
});

test('a backup works with a plain Y.Doc and no database', () => {
  return exportBackup({ doc: docWithChat() }).then((text) => {
    const restored = importBackup(text);
    assert.deepEqual(restored.meta, []);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, restored.update);
    assert.equal(doc.getArray('chat').length, 1);
  });
});

test('the file says what it leaves out, and that the vault stays encrypted', async () => {
  const text = await exportBackup({ doc: new Y.Doc() });
  const parsed = JSON.parse(text);
  assert.equal(parsed.format, 'tpt-family-hub-backup');
  assert.equal(parsed.version, BACKUP_VERSION);
  assert.ok(parsed.notes.some((n) => /identity/.test(n)));
  assert.ok(parsed.notes.some((n) => /vault/i.test(n)));
});

test('an unknown backup version is refused', async () => {
  const parsed = JSON.parse(await exportBackup({ doc: new Y.Doc() }));
  parsed.version = 2;
  assert.throws(() => importBackup(JSON.stringify(parsed)), /version 2 is not supported/);
});

test('a file that is not a backup is refused', async () => {
  assert.throws(() => importBackup('{"hello":1}'), /not a tpt-family-hub backup/);
  assert.throws(() => importBackup('not json'), /not valid JSON/);
});

test('corrupt base64 in the document is refused', async () => {
  const parsed = JSON.parse(await exportBackup({ doc: docWithChat() }));
  parsed.document = 'abc!';
  assert.throws(() => importBackup(JSON.stringify(parsed)), /not valid base64/);
  parsed.document = 'abcde';
  assert.throws(() => importBackup(JSON.stringify(parsed)), /not valid base64/);
});

test('base64 that decodes to something that is not a Yjs update is refused', async () => {
  const parsed = JSON.parse(await exportBackup({ doc: new Y.Doc() }));
  parsed.document = bytesToBase64(new Uint8Array([255, 255, 255, 255, 1, 2, 3]));
  assert.throws(() => importBackup(JSON.stringify(parsed)), /not a valid document/);
});

test('identity records in a hand-edited file are dropped on import', async () => {
  const parsed = JSON.parse(await exportBackup({ doc: new Y.Doc() }));
  parsed.meta = [{ key: 'identity', value: { privateKey: { $bytes: 'AAAA' } } }, { key: 'hubRoom', value: { code: '111111' } }];
  const restored = importBackup(JSON.stringify(parsed));
  assert.deepEqual(restored.meta.map((r) => r.key), ['hubRoom']);
});
