// Album metadata on the shared Yjs document (TPT Solutions, MIT OR Apache-2.0).
// Schema: docs/adr/0022-album-storage.md.
//   doc.getMap('album')          photoId -> Y.Map { id, takenAt, addedBy, width, height, thumbRef, storageKey, blobId,
//                                                   albums: Y.Map<albumId, true>, favouritedBy: Y.Map<deviceId, true> }
//   doc.getMap('albumList')      albumId -> Y.Map { id, name, createdBy, createdAt }
//   doc.getMap('albumComments')  `${photoId}|${commentId}` -> Y.Map { id, photoId, body, by, ts }
// Image bytes are not in the document: Hub photos are in Wasabi (storageKey), P2P photos are Blobs in IndexedDB (blobId).

import * as Y from 'yjs';

const PHOTOS = 'album';
const ALBUMS = 'albumList';
const COMMENTS = 'albumComments';
const MAX_COMMENT_CHARS = 1000;

function photoMap(doc) {
  return doc.getMap(PHOTOS);
}

function plainPhoto(m) {
  const albums = m.get('albums');
  const favs = m.get('favouritedBy');
  return {
    id: m.get('id'),
    takenAt: m.get('takenAt') ?? 0,
    addedBy: m.get('addedBy') ?? null,
    width: m.get('width') ?? null,
    height: m.get('height') ?? null,
    thumbRef: m.get('thumbRef') ?? null,
    storageKey: m.get('storageKey') ?? null,
    blobId: m.get('blobId') ?? null,
    albums: albums ? [...albums.keys()].sort() : [],
    favouritedBy: favs ? [...favs.keys()].sort() : [],
  };
}

/**
 * Add a photo's metadata. The id must be unique; adding an existing id is an error, so two devices
 * cannot silently replace each other's photo.
 * @param {{ id: string, takenAt: number, addedBy: string, width?: number, height?: number, thumbRef?: string|null, storageKey?: string|null, blobId?: string|null }} photo
 */
export function addPhoto(doc, photo) {
  if (!photo?.id) throw new Error('A photo needs an id.');
  if (!Number.isFinite(photo.takenAt)) throw new Error('A photo needs a time.');
  if (photoMap(doc).has(photo.id)) throw new Error(`Photo ${photo.id} already exists.`);
  if (!photo.storageKey && !photo.blobId) throw new Error('A photo needs a storage key (Hub) or a blob id (P2P).');
  const m = new Y.Map();
  doc.transact(() => {
    m.set('id', photo.id);
    m.set('takenAt', photo.takenAt);
    m.set('addedBy', photo.addedBy ?? null);
    m.set('width', photo.width ?? null);
    m.set('height', photo.height ?? null);
    m.set('thumbRef', photo.thumbRef ?? null);
    m.set('storageKey', photo.storageKey ?? null);
    m.set('blobId', photo.blobId ?? null);
    m.set('albums', new Y.Map());
    m.set('favouritedBy', new Y.Map());
    photoMap(doc).set(photo.id, m);
  });
  return photo.id;
}

function findPhoto(doc, photoId) {
  const m = photoMap(doc).get(photoId);
  if (!m) throw new Error(`No photo ${photoId}`);
  return m;
}

/** Favourite or unfavourite a photo for one device. Two devices toggling their own key never conflict. */
export function toggleFavourite(doc, photoId, deviceId) {
  const favs = findPhoto(doc, photoId).get('favouritedBy');
  const on = !favs.has(deviceId);
  if (on) favs.set(deviceId, true);
  else favs.delete(deviceId);
  return on;
}

/** Create an album. Calling again with the same id is a no-op. */
export function createAlbum(doc, { id, name, createdBy, createdAt = Date.now() }) {
  const clean = String(name ?? '').trim();
  if (!clean) throw new Error('An album needs a name.');
  if (clean.length > 80) throw new Error('The album name is longer than 80 characters.');
  const albums = doc.getMap(ALBUMS);
  if (albums.has(id)) return id;
  const m = new Y.Map();
  doc.transact(() => {
    m.set('id', id);
    m.set('name', clean);
    m.set('createdBy', createdBy ?? null);
    m.set('createdAt', createdAt);
    albums.set(id, m);
  });
  return id;
}

export function albumsSnapshot(doc) {
  return [...doc.getMap(ALBUMS).values()]
    .map((m) => ({ id: m.get('id'), name: m.get('name'), createdBy: m.get('createdBy') ?? null, createdAt: m.get('createdAt') ?? 0 }))
    .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Put a photo in an album. Idempotent. */
export function addToAlbum(doc, photoId, albumId) {
  if (!doc.getMap(ALBUMS).has(albumId)) throw new Error(`No album ${albumId}`);
  findPhoto(doc, photoId).get('albums').set(albumId, true);
}

/** Add a comment to a photo. Returns the comment key. */
export function addComment(doc, { photoId, commentId, body, by, ts = Date.now() }) {
  findPhoto(doc, photoId);
  const clean = String(body ?? '').trim();
  if (!clean) throw new Error('The comment is empty.');
  if (clean.length > MAX_COMMENT_CHARS) throw new Error(`Comments are limited to ${MAX_COMMENT_CHARS} characters.`);
  const key = `${photoId}|${commentId}`;
  const m = new Y.Map();
  doc.transact(() => {
    m.set('id', commentId);
    m.set('photoId', photoId);
    m.set('body', clean);
    m.set('by', by ?? null);
    m.set('ts', ts);
    doc.getMap(COMMENTS).set(key, m);
  });
  return key;
}

/** Comments on one photo, oldest first. */
export function commentsFor(doc, photoId) {
  const out = [];
  for (const m of doc.getMap(COMMENTS).values()) {
    if (m.get('photoId') !== photoId) continue;
    out.push({ id: m.get('id'), photoId, body: m.get('body'), by: m.get('by') ?? null, ts: m.get('ts') ?? 0 });
  }
  return out.sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * Every photo, newest first. Ties on the time are broken by id, so every device lists them the same way.
 */
export function timelineSnapshot(doc) {
  return [...photoMap(doc).values()]
    .map(plainPhoto)
    .sort((a, b) => b.takenAt - a.takenAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}

export function photo(doc, photoId) {
  const m = photoMap(doc).get(photoId);
  return m ? plainPhoto(m) : null;
}
