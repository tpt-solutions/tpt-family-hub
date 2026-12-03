import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openAppStore, META_STORE } from '../src/lib/store/index.js';
import { FakeIDBFactory } from './fake-indexeddb.js';

function memoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
}

test('the app store counts opens across reloads', async () => {
  const factory = new FakeIDBFactory();
  const storage = memoryStorage();
  const first = await openAppStore({ factory, storage });
  assert.equal(first.opens, 1);
  assert.equal(first.evicted, false);
  first.persist.detach();
  first.db.close();

  const second = await openAppStore({ factory, storage });
  assert.equal(second.opens, 2);
  assert.equal(second.doc.getMap('app').get('opens'), 2);
  assert.equal(second.evicted, false);
});

test('clearing the database while the flag is set is reported as eviction', async () => {
  const factory = new FakeIDBFactory();
  const storage = memoryStorage();
  const first = await openAppStore({ factory, storage });
  first.persist.detach();

  // Simulate the browser removing IndexedDB under storage pressure: drop the meta record only.
  await first.db.delete(META_STORE, 'installed');
  const after = await openAppStore({ factory, storage });
  assert.equal(after.evicted, true);
});
