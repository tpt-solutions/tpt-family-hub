import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/lib/db/indexeddb.js';
import { FakeIDBFactory } from './fake-indexeddb.js';
import { savePhotoBlob, loadPhotoBlob, BLOB_STORE, uploadToHub, downloadFromHub, hubKeyFor } from '../src/lib/album/storage.js';

test('a photo blob is saved in IndexedDB and read back as a Blob', async () => {
  const db = await openDatabase({ name: 'album-test', version: 1, stores: [{ name: BLOB_STORE }], factory: new FakeIDBFactory() });
  const blob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/webp' });
  await savePhotoBlob(db, 'photo-1', blob);
  const back = await loadPhotoBlob(db, 'photo-1');
  assert.equal(back.size, 4);
  await assert.rejects(loadPhotoBlob(db, 'missing'), /not on this device/);
  db.close();
});

// Records each request and answers like tpt-cortex: /api/presign returns {url, expires}; the URL is then fetched.
function fakeHub({ presignStatus = 200, putStatus = 200 } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? 'GET', headers: init.headers, body: init.body });
    if (String(url).includes('/api/presign')) {
      if (presignStatus !== 200) return new Response('{}', { status: presignStatus });
      const u = new URL(url);
      const method = u.searchParams.get('method');
      return Response.json({ url: `https://s3.example.test/${u.searchParams.get('key')}?X-Amz-Method=${method}`, expires: 60 });
    }
    return new Response(init.method === 'PUT' ? null : new Blob(['photo']), { status: putStatus });
  };
  return { calls, fetch };
}

test('a photo uploads to Wasabi through a presigned PUT, and the key is random-looking', async () => {
  const hub = fakeHub();
  const blob = new Blob(['webp-bytes'], { type: 'image/webp' });
  const key = await uploadToHub({ fetch: hub.fetch, base: 'http://hub.local:9911/', room: '123456', device: 'mum-phone' }, { photoId: 'abc', blob });
  assert.equal(key, hubKeyFor('abc'));
  const presign = new URL(hub.calls[0].url);
  assert.equal(presign.pathname, '/api/presign');
  assert.equal(presign.searchParams.get('method'), 'put');
  assert.equal(presign.searchParams.get('room'), '123456');
  assert.equal(hub.calls[1].method, 'PUT');
  assert.equal(hub.calls[1].headers['Content-Type'], 'image/webp');
  assert.ok(hub.calls[1].url.startsWith('https://s3.example.test/photos/abc.webp'));
});

test('a refused presign or a failed PUT is reported, not swallowed', async () => {
  const refused = fakeHub({ presignStatus: 403 });
  await assert.rejects(uploadToHub({ fetch: refused.fetch, base: 'http://h/', room: '1', device: 'd' }, { photoId: 'x', blob: new Blob(['a']) }), /refused the request \(403\)/);
  const failed = fakeHub({ putStatus: 500 });
  await assert.rejects(uploadToHub({ fetch: failed.fetch, base: 'http://h/', room: '1', device: 'd' }, { photoId: 'x', blob: new Blob(['a']) }), /upload failed \(500\)/);
});

test('a photo downloads on demand with a GET presign', async () => {
  const hub = fakeHub();
  const blob = await downloadFromHub({ fetch: hub.fetch, base: 'http://h/', room: '1', device: 'd' }, 'photos/abc.webp');
  assert.equal(new URL(hub.calls[0].url).searchParams.get('method'), 'get');
  assert.ok(blob instanceof Blob);
});

test('the presign request carries a proof made with the room code, which the daemon checks', async () => {
  const { createHmac } = await import('node:crypto');
  const hub = fakeHub();
  await uploadToHub({ fetch: hub.fetch, base: 'http://hub.test', room: '123456', device: 'dev-a' }, { photoId: 'p1', blob: new Blob([new Uint8Array([1, 2, 3])]) });
  const presign = new URL(hub.calls[0].url);
  const ts = presign.searchParams.get('ts');
  const proof = presign.searchParams.get('proof');
  const key = presign.searchParams.get('key');
  assert.match(ts, /^\d+$/);
  assert.match(proof, /^[0-9a-f]{64}$/);
  const expected = createHmac('sha256', '123456')
    .update(['tpt-presign-v1', 'dev-a', 'put', key, ts].join('\n'))
    .digest('hex');
  assert.equal(proof, expected);
  // The device id is not the secret: a different room code gives a different proof.
  const { presignProof } = await import('../src/lib/album/storage.js');
  assert.notEqual(await presignProof({ code: '654321', device: 'dev-a', method: 'put', key, ts }), proof);
});
