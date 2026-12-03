import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/lib/db/indexeddb.js';
import { FakeIDBFactory } from './fake-indexeddb.js';

const SPEC = {
  name: 'tpt-test',
  version: 1,
  stores: [
    { name: 'chat', keyPath: 'id' },
    { name: 'kv' },
    { name: 'log', autoIncrement: true },
    { name: 'blobs' },
  ],
};

async function open(factory = new FakeIDBFactory()) {
  return openDatabase({ ...SPEC, factory });
}

test('open creates every declared store on first run', async () => {
  const db = await open();
  assert.deepEqual(db.storeNames.sort(), ['blobs', 'chat', 'kv', 'log']);
});

test('reopening keeps existing data and does not re-create stores', async () => {
  const factory = new FakeIDBFactory();
  const first = await open(factory);
  await first.put('kv', 'hello', 'greeting');
  first.close();
  const second = await open(factory);
  assert.equal(await second.get('kv', 'greeting'), 'hello');
});

test('bumping the version adds new stores without losing old ones', async () => {
  const factory = new FakeIDBFactory();
  await open(factory);
  const db = await openDatabase({
    ...SPEC,
    version: 2,
    stores: [...SPEC.stores, { name: 'calendar', keyPath: 'id' }],
    factory,
  });
  assert.ok(db.storeNames.includes('calendar'));
  assert.ok(db.storeNames.includes('chat'));
});

test('put and get round-trip with a keyPath store', async () => {
  const db = await open();
  await db.put('chat', { id: 'm1', body: 'hi' });
  assert.deepEqual(await db.get('chat', 'm1'), { id: 'm1', body: 'hi' });
});

test('get returns undefined for a missing key', async () => {
  const db = await open();
  assert.equal(await db.get('kv', 'nope'), undefined);
});

test('add rejects a duplicate key with ConstraintError', async () => {
  const db = await open();
  await db.add('kv', 1, 'a');
  await assert.rejects(db.add('kv', 2, 'a'), { name: 'ConstraintError' });
  assert.equal(await db.get('kv', 'a'), 1);
});

test('delete removes a record', async () => {
  const db = await open();
  await db.put('kv', 'x', 'k');
  await db.delete('kv', 'k');
  assert.equal(await db.get('kv', 'k'), undefined);
});

test('getAll returns values in key order', async () => {
  const db = await open();
  await db.put('kv', 'b', 'b');
  await db.put('kv', 'a', 'a');
  assert.deepEqual(await db.getAll('kv'), ['a', 'b']);
});

test('autoIncrement store assigns ascending keys', async () => {
  const db = await open();
  await db.add('log', 'first');
  await db.add('log', 'second');
  const seen = [];
  await db.iterate('log', (value, key) => {
    seen.push([key, value]);
  });
  assert.deepEqual(seen, [
    [1, 'first'],
    [2, 'second'],
  ]);
});

test('cursor iteration can stop early', async () => {
  const db = await open();
  for (const k of ['a', 'b', 'c', 'd']) await db.put('kv', k.toUpperCase(), k);
  const visited = [];
  await db.iterate('kv', (value) => {
    visited.push(value);
    if (visited.length === 2) return false;
  });
  assert.deepEqual(visited, ['A', 'B']);
});

test('cursor respects a lower-bound query and reverse direction', async () => {
  const db = await open();
  for (const k of [1, 2, 3, 4]) await db.put('kv', k * 10, k);
  const forward = [];
  await db.iterate('kv', (v) => {
    forward.push(v);
  }, { query: { lower: 2, lowerOpen: true } });
  assert.deepEqual(forward, [30, 40]);
  const reverse = [];
  await db.iterate('kv', (v) => {
    reverse.push(v);
  }, { direction: 'prev' });
  assert.deepEqual(reverse, [40, 30, 20, 10]);
});

test('a failing transaction rolls back its writes', async () => {
  const db = await open();
  await db.put('kv', 'keep', 'stable');
  await assert.rejects(
    db.transaction(['kv'], 'readwrite', (t) => {
      const kv = t.store('kv');
      kv.put('changed', 'stable');
      kv.add('dup', 'stable'); // duplicate key: fails and aborts the transaction
    }),
  );
  assert.equal(await db.get('kv', 'stable'), 'keep');
});

test('transaction callback that throws rejects and writes nothing', async () => {
  const db = await open();
  await assert.rejects(
    db.transaction('kv', 'readwrite', (t) => {
      t.store('kv').put('value', 'k');
      throw new Error('boom');
    }),
    { message: 'boom' },
  );
  assert.equal(await db.get('kv', 'k'), undefined);
});

test('blobs are stored and returned as values', async () => {
  const db = await open();
  const blob = new Blob(['photo-bytes'], { type: 'image/webp' });
  await db.putBlob('blobs', 'photo-1', blob);
  const back = await db.getBlob('blobs', 'photo-1');
  assert.equal(back.type, 'image/webp');
  assert.equal(await back.text(), 'photo-bytes');
});

test('open rejects clearly when IndexedDB is missing', async () => {
  await assert.rejects(openDatabase({ ...SPEC, factory: null }), /IndexedDB is not available/);
});
