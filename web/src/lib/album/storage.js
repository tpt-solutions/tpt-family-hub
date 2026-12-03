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
 * Ask tpt-cortex for a presigned URL (GET /api/presign, room members only), then do the request.
 * @param {{ fetch?: typeof fetch, base: string, room: string, device: string }} ctx
 */
async function presign(ctx, method, key) {
  const f = ctx.fetch ?? globalThis.fetch;
  const url = new URL('/api/presign', ctx.base);
  url.search = new URLSearchParams({ room: ctx.room, device: ctx.device, method, key }).toString();
  const r = await f(url.toString());
  if (!r.ok) throw new Error(`The hub refused the request (${r.status}).`);
  const body = await r.json();
  if (!body.url) throw new Error('The hub did not return a link.');
  return body.url;
}

/** Upload a photo to Wasabi. Returns the storage key to record in the document. */
export async function uploadToHub(ctx, { photoId, blob }) {
  const key = hubKeyFor(photoId);
  const url = await presign(ctx, 'put', key);
  const f = ctx.fetch ?? globalThis.fetch;
  const r = await f(url, { method: 'PUT', body: blob, headers: { 'Content-Type': 'image/webp' } });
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
