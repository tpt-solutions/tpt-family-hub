import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getStorageStatus, requestPersistence, evaluateEviction } from '../src/lib/db/quota.js';

test('getStorageStatus reports usage, ratio and persistence', async () => {
  const storage = {
    estimate: async () => ({ usage: 400, quota: 1000 }),
    persisted: async () => true,
  };
  const s = await getStorageStatus({ storage });
  assert.equal(s.supported, true);
  assert.equal(s.ratio, 0.4);
  assert.equal(s.persisted, true);
  assert.deepEqual(s.warnings, []);
});

test('getStorageStatus warns when usage passes the threshold', async () => {
  const storage = { estimate: async () => ({ usage: 850, quota: 1000 }), persisted: async () => true };
  const s = await getStorageStatus({ storage });
  assert.deepEqual(s.warnings, ['quota-high']);
});

test('getStorageStatus warns when persistence is not granted', async () => {
  const storage = { estimate: async () => ({ usage: 1, quota: 1000 }), persisted: async () => false };
  const s = await getStorageStatus({ storage });
  assert.deepEqual(s.warnings, ['not-persistent']);
});

test('getStorageStatus degrades gracefully when the API is missing', async () => {
  const s = await getStorageStatus({ storage: undefined });
  assert.equal(s.supported, false);
  assert.deepEqual(s.warnings, ['unsupported']);
});

test('requestPersistence returns false when declined or thrown', async () => {
  assert.equal(await requestPersistence({ persist: async () => false }), false);
  assert.equal(
    await requestPersistence({
      persist: async () => {
        throw new Error('nope');
      },
    }),
    false,
  );
  assert.equal(await requestPersistence({}), false);
});

test('evaluateEviction flags data that was written and is now gone', () => {
  assert.deepEqual(evaluateEviction({ flagSet: true, installedRecordPresent: false }), { evicted: true });
  assert.deepEqual(evaluateEviction({ flagSet: true, installedRecordPresent: true }), { evicted: false });
  assert.deepEqual(evaluateEviction({ flagSet: false, installedRecordPresent: false }), { evicted: false });
});
