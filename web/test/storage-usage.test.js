import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatBytes, photoBlobUsage, usageLines } from '../src/lib/db/usage.js';
import { BLOB_STORE } from '../src/lib/album/storage.js';

test('formatBytes uses units people read', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1024), '1.0 KB');
  assert.equal(formatBytes(18.4 * 1024), '18 KB');
  assert.equal(formatBytes(3.2 * 1024 * 1024), '3.2 MB');
  assert.equal(formatBytes(1.1 * 1024 ** 3), '1.1 GB');
  assert.equal(formatBytes(-1), 'unknown');
  assert.equal(formatBytes(NaN), 'unknown');
});

test('photoBlobUsage counts and sizes only the blob store', async () => {
  const seen = [];
  const db = {
    async iterate(store, visit) {
      seen.push(store);
      visit({ size: 400 * 1024 }, 'p1');
      visit({ size: 100 * 1024 }, 'p2');
    },
  };
  assert.deepEqual(await photoBlobUsage(db), { count: 2, bytes: 500 * 1024 });
  assert.deepEqual(seen, [BLOB_STORE]);
});

test('usageLines states photos, app total against quota, and persistence', () => {
  const lines = usageLines(
    { supported: true, usage: 300 * 1024 * 1024, quota: 1024 ** 3, ratio: 0.29, persisted: true },
    { count: 12, bytes: 9 * 1024 * 1024 },
  );
  assert.equal(lines[0], 'Photos on this device: 12 (9.0 MB).');
  assert.equal(lines[1], 'App data in total: 300 MB of 1.0 GB available (29%).');
  assert.equal(lines[2], 'The browser keeps this data unless you clear it.');
});

test('usageLines warns when the browser may evict, and says so when usage is unknown', () => {
  const lines = usageLines(
    { supported: false, usage: null, quota: null, ratio: null, persisted: false },
    { count: 0, bytes: 0 },
  );
  assert.deepEqual(lines, [
    'Photos on this device: 0 (0 B).',
    'This browser does not report total storage use.',
    'The browser may delete this data under storage pressure.',
  ]);
});
