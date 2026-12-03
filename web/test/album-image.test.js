import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compressToBudget, makeThumbnail, MAX_EDGE, THUMB_EDGE, BUDGET_BYTES } from '../src/lib/album/image.js';

// A codec whose output size shrinks with quality and edge, so the loop has real work to do.
function fakeCodec({ bytesAt }) {
  const calls = [];
  return {
    calls,
    async encode(decoded, { maxEdge, quality }) {
      calls.push({ maxEdge, quality });
      const scale = Math.min(1, maxEdge / Math.max(decoded.width, decoded.height));
      const blob = { size: bytesAt(quality, scale), type: 'image/webp' };
      return { blob, width: Math.round(decoded.width * scale), height: Math.round(decoded.height * scale) };
    },
  };
}

const decoded = { width: 4000, height: 3000 };

test('a photo that already fits is encoded once at the full edge and top quality', async () => {
  const codec = fakeCodec({ bytesAt: () => 100 * 1024 });
  const out = await compressToBudget(decoded, { codec });
  assert.equal(out.attempts, 1);
  assert.equal(out.maxEdge, MAX_EDGE);
  assert.equal(out.quality, 0.9);
  assert.equal(out.width, 2048);
  assert.equal(out.height, 1536);
});

test('the loop lowers quality until the blob fits the budget', async () => {
  const codec = fakeCodec({ bytesAt: (q) => Math.round(q * 1000 * 1024) });
  const out = await compressToBudget(decoded, { codec });
  assert.ok(out.blob.size <= BUDGET_BYTES);
  assert.equal(out.maxEdge, MAX_EDGE, 'quality was enough, so the edge stayed');
  assert.ok(out.quality < 0.9);
});

test('when quality is not enough, the longest edge is reduced too', async () => {
  const codec = fakeCodec({ bytesAt: (q, scale) => Math.round(q * scale * 2000 * 1024) });
  const out = await compressToBudget(decoded, { codec });
  assert.ok(out.blob.size <= BUDGET_BYTES);
  assert.ok(out.maxEdge < MAX_EDGE);
});

test('a photo that can never fit is refused with a clear message', async () => {
  const codec = fakeCodec({ bytesAt: () => 10 * 1024 * 1024 });
  await assert.rejects(compressToBudget(decoded, { codec }), /small enough/);
});

test('the thumbnail uses the thumbnail edge', async () => {
  const codec = fakeCodec({ bytesAt: () => 5000 });
  const thumb = await makeThumbnail(decoded, { codec });
  assert.equal(thumb.width, THUMB_EDGE);
  assert.equal(thumb.height, 240);
});
