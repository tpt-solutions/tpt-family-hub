import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { openDatabase } from '../src/lib/db/indexeddb.js';
import { persistDoc, compact, UPDATES_STORE, SNAPSHOTS_STORE } from '../src/lib/persistence/yjs-store.js';
import { FakeIDBFactory } from './fake-indexeddb.js';

const STORES = [
  { name: UPDATES_STORE, autoIncrement: true },
  { name: SNAPSHOTS_STORE },
];

async function openFresh(factory = new FakeIDBFactory()) {
  return openDatabase({ name: 'tpt-yjs-test', version: 1, stores: STORES, factory });
}

test('edits are appended to the update log and survive a reload', async () => {
  const factory = new FakeIDBFactory();
  const db = await openFresh(factory);

  const doc = new Y.Doc();
  const handle = await persistDoc(db, doc);
  doc.getMap('chat').set('m1', 'hello');
  doc.getArray('lists').push(['milk']);
  await handle.flush();
  handle.detach();

  const reopened = await openFresh(factory);
  const doc2 = new Y.Doc();
  const handle2 = await persistDoc(reopened, doc2);
  assert.equal(handle2.replayed, 2);
  assert.equal(doc2.getMap('chat').get('m1'), 'hello');
  assert.deepEqual(doc2.getArray('lists').toArray(), ['milk']);
});

test('loading does not write the replayed updates back to the log', async () => {
  const factory = new FakeIDBFactory();
  const db = await openFresh(factory);
  const doc = new Y.Doc();
  const h = await persistDoc(db, doc);
  doc.getMap('m').set('a', 1);
  await h.flush();
  h.detach();

  const doc2 = new Y.Doc();
  const h2 = await persistDoc(await openFresh(factory), doc2);
  await h2.flush();
  let count = 0;
  await (await openFresh(factory)).iterate(UPDATES_STORE, () => {
    count += 1;
  });
  assert.equal(count, 1);
  assert.equal(h2.replayed, 1);
});

test('compaction folds the log into a snapshot and keeps state', async () => {
  const factory = new FakeIDBFactory();
  const db = await openFresh(factory);
  const doc = new Y.Doc();
  const h = await persistDoc(db, doc);
  for (let i = 0; i < 5; i += 1) doc.getMap('m').set(`k${i}`, i);
  await h.flush();
  await h.compact();
  h.detach();

  let logged = 0;
  await db.iterate(UPDATES_STORE, () => {
    logged += 1;
  });
  assert.equal(logged, 0, 'covered updates are deleted');

  const doc2 = new Y.Doc();
  await persistDoc(await openFresh(factory), doc2);
  assert.equal(doc2.getMap('m').get('k4'), 4);
  assert.equal(doc2.getMap('m').size, 5);
});

test('updates after compaction are replayed on top of the snapshot', async () => {
  const factory = new FakeIDBFactory();
  const db = await openFresh(factory);
  const doc = new Y.Doc();
  const h = await persistDoc(db, doc);
  doc.getMap('m').set('before', 'x');
  await h.compact();
  doc.getMap('m').set('after', 'y');
  await h.flush();
  h.detach();

  const doc2 = new Y.Doc();
  const h2 = await persistDoc(await openFresh(factory), doc2);
  assert.equal(h2.replayed, 1);
  assert.equal(doc2.getMap('m').get('before'), 'x');
  assert.equal(doc2.getMap('m').get('after'), 'y');
});

test('automatic compaction runs after compactEvery appended updates', async () => {
  const factory = new FakeIDBFactory();
  const db = await openFresh(factory);
  const doc = new Y.Doc();
  const h = await persistDoc(db, doc, { compactEvery: 3 });
  for (let i = 0; i < 3; i += 1) doc.getMap('m').set(`k${i}`, i);
  await h.flush();
  h.detach();
  const snap = await db.get(SNAPSHOTS_STORE, 'latest');
  assert.ok(snap, 'a snapshot was written');
  assert.equal(snap.upTo, 3);
});

test('compact on an empty database writes an empty snapshot without error', async () => {
  const db = await openFresh();
  await compact(db, new Y.Doc());
  const snap = await db.get(SNAPSHOTS_STORE, 'latest');
  assert.equal(snap.upTo, 0);
});
