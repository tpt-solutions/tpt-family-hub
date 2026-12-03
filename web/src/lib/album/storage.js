// Where photo bytes live (TPT Solutions, MIT OR Apache-2.0). Design: docs/adr/0022-album-storage.md.
//   P2P Mode: the WebP Blob is kept in a local IndexedDB store and sent to paired devices in chunks (transfer.js).
//   Hub Mode: the WebP Blob is PUT to Wasabi through a presigned URL that tpt-cortex issues to room members.
// Metadata (ids, times, favourites, comments, and the thumbnail) always travels in the Yjs document.

export const BLOB_STORE = 'blobs';

/** Save a photo's Blob locally. `db` is the app's database wrapper (web/src/lib/db/indexeddb.js). */
export async function savePhotoBlob(db, blobId, blob) {
  await db.putBlob(BLOB_STORE, blobId, blob);
  return blobId;
}

export async function loadPhotoBlob(db, blobId) {
  const blob = await db.getBlob(BLOB_STORE, blobId);
  if (!blob) throw new Error('This photo is not on this device yet.');
  return blob;
}

/** The object key for a Hub photo. Keys are random, so they do not reveal names or dates. */
export function hubKeyFor(photoId) {
  return `photos/${photoId}.webp`;
}

/**
 * The proof that a presign request comes from a room member. It is HMAC-SHA256 keyed by the room code, over the
 * same text the daemon checks (cortex/src/rooms.rs, presign_message). The code is the shared secret: a device id
 * alone does not authorise a request.
 * @returns {Promise<string>} lowercase hex
 */
export async function presignProof({ code, device, method, key, ts }) {
  const enc = new TextEncoder();
  const k = await globalThis.crypto.subtle.importKey('raw', enc.encode(code), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const text = ['tpt-presign-v1', device, method, key, ts].join('\n');
  const sig = await globalThis.crypto.subtle.sign('HMAC', k, enc.encode(text));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Ask tpt-cortex for a presigned URL (GET /api/presign, room members only), then do the request.
 * @param {{ fetch?: typeof fetch, base: string, room: string, device: string, now?: () => number }} ctx
 *   `room` is the family room code; `now` returns Unix seconds (tests pass a fixed clock).
 */
async function presign(ctx, method, key) {
  const f = ctx.fetch ?? globalThis.fetch;
  const url = new URL('/api/presign', ctx.base);
  const m = method.toLowerCase();
  const ts = String((ctx.now ?? (() => Math.floor(Date.now() / 1000)))());
  const proof = await presignProof({ code: ctx.room, device: ctx.device, method: m, key, ts });
  url.search = new URLSearchParams({ room: ctx.room, device: ctx.device, method: m, key, ts, proof }).toString();
  const r = await f(url.toString());
  if (!r.ok) throw new Error(`The hub refused the request (${r.status}).`);
  const body = await r.json();
  if (!body.url) throw new Error('The hub did not return a link.');
  return body.url;
}

/** Upload a photo to Wasabi. Returns the storage key to record in the document. */
export async function uploadToHub(ctx, { photoId, blob }) {
  return uploadBytesToHub(ctx, hubKeyFor(photoId), blob, 'image/webp');
}

/** Upload any object to Wasabi under `key`, through a presigned PUT. Returns the key. */
export async function uploadBytesToHub(ctx, key, blob, contentType) {
  const url = await presign(ctx, 'put', key);
  const f = ctx.fetch ?? globalThis.fetch;
  const r = await f(url, { method: 'PUT', body: blob, headers: { 'Content-Type': contentType } });
  if (!r.ok) throw new Error(`The upload failed (${r.status}).`);
  return key;
}

/** Fetch a photo from Wasabi on demand. */
export async function downloadFromHub(ctx, key) {
  const f = ctx.fetch ?? globalThis.fetch;
  const url = await presign(ctx, 'get', key);
  const r = await f(url);
  if (!r.ok) throw new Error(`The download failed (${r.status}).`);
  return r.blob();
}
