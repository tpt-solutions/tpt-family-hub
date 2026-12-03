import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { addPhoto, toggleFavourite, createAlbum, addToAlbum, addComment, timelineSnapshot, commentsFor, albumsSnapshot, photo } from '../src/lib/album/doc.js';
import { pageAfter } from '../src/lib/album/timeline.js';

function sync(from, to) {
  Y.applyUpdate(to, Y.encodeStateAsUpdate(from));
}

test('a photo needs an id, a time and a storage reference', () => {
  const doc = new Y.Doc();
  assert.throws(() => addPhoto(doc, { id: 'p', takenAt: 1, addedBy: 'a' }), /storage key/);
  assert.throws(() => addPhoto(doc, { id: 'p', takenAt: NaN, addedBy: 'a', blobId: 'b' }), /needs a time/);
  addPhoto(doc, { id: 'p1', takenAt: 1, addedBy: 'a', blobId: 'b1' });
  assert.throws(() => addPhoto(doc, { id: 'p1', takenAt: 2, addedBy: 'a', blobId: 'b2' }), /already exists/);
});

test('the timeline is newest first, with ties broken by id', () => {
  const doc = new Y.Doc();
  addPhoto(doc, { id: 'old', takenAt: 100, addedBy: 'a', blobId: 'x' });
  addPhoto(doc, { id: 'tie-b', takenAt: 200, addedBy: 'a', blobId: 'x' });
  addPhoto(doc, { id: 'tie-a', takenAt: 200, addedBy: 'a', blobId: 'x' });
  assert.deepEqual(timelineSnapshot(doc).map((p) => p.id), ['tie-b', 'tie-a', 'old']);
});

test('favourites are per device and toggle', () => {
  const doc = new Y.Doc();
  addPhoto(doc, { id: 'p', takenAt: 1, addedBy: 'a', blobId: 'x' });
  assert.equal(toggleFavourite(doc, 'p', 'mum'), true);
  assert.equal(toggleFavourite(doc, 'p', 'dad'), true);
  assert.deepEqual(photo(doc, 'p').favouritedBy, ['dad', 'mum']);
  assert.equal(toggleFavourite(doc, 'p', 'mum'), false);
  assert.deepEqual(photo(doc, 'p').favouritedBy, ['dad']);
});

test('albums hold photos, and adding to a missing album is refused', () => {
  const doc = new Y.Doc();
  addPhoto(doc, { id: 'p', takenAt: 1, addedBy: 'a', blobId: 'x' });
  createAlbum(doc, { id: 'al', name: 'Holiday', createdBy: 'a', createdAt: 5 });
  createAlbum(doc, { id: 'al', name: 'Holiday again', createdBy: 'b' });
  assert.deepEqual(albumsSnapshot(doc).map((a) => a.name), ['Holiday']);
  addToAlbum(doc, 'p', 'al');
  addToAlbum(doc, 'p', 'al');
  assert.deepEqual(photo(doc, 'p').albums, ['al']);
  assert.throws(() => addToAlbum(doc, 'p', 'nope'), /No album/);
});

test('comments are attached to one photo, oldest first, and length-limited', () => {
  const doc = new Y.Doc();
  addPhoto(doc, { id: 'p', takenAt: 1, addedBy: 'a', blobId: 'x' });
  addPhoto(doc, { id: 'q', takenAt: 2, addedBy: 'a', blobId: 'x' });
  addComment(doc, { photoId: 'p', commentId: 'c2', body: 'second', by: 'dad', ts: 20 });
  addComment(doc, { photoId: 'p', commentId: 'c1', body: 'first', by: 'mum', ts: 10 });
  addComment(doc, { photoId: 'q', commentId: 'c3', body: 'other photo', by: 'mum', ts: 5 });
  assert.deepEqual(commentsFor(doc, 'p').map((c) => c.body), ['first', 'second']);
  assert.throws(() => addComment(doc, { photoId: 'p', commentId: 'c4', body: '  ', by: 'x' }), /empty/);
  assert.throws(() => addComment(doc, { photoId: 'p', commentId: 'c5', body: 'x'.repeat(1001), by: 'x' }), /limited/);
});

test('concurrent photos and favourites from two devices converge', () => {
  const a = new Y.Doc();
  const b = new Y.Doc();
  addPhoto(a, { id: 'pa', takenAt: 10, addedBy: 'mum', blobId: 'ba' });
  addPhoto(b, { id: 'pb', takenAt: 20, addedBy: 'dad', blobId: 'bb' });
  toggleFavourite(a, 'pa', 'mum');
  sync(a, b);
  sync(b, a);
  assert.deepEqual(timelineSnapshot(a), timelineSnapshot(b));
  assert.deepEqual(timelineSnapshot(a).map((p) => p.id), ['pb', 'pa']);
});

test('pageAfter returns pages in order and finishes', () => {
  const items = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id }));
  const first = pageAfter(items, null, 2);
  assert.deepEqual(first.items.map((i) => i.id), ['a', 'b']);
  const second = pageAfter(items, first.next, 2);
  assert.deepEqual(second.items.map((i) => i.id), ['c', 'd']);
  const last = pageAfter(items, second.next, 2);
  assert.deepEqual(last.items.map((i) => i.id), ['e']);
  assert.equal(last.next, null);
});

test('an unknown cursor restarts from the top, and a bad size is refused', () => {
  const items = [{ id: 'a' }, { id: 'b' }];
  assert.deepEqual(pageAfter(items, 'gone', 5).items.map((i) => i.id), ['a', 'b']);
  assert.throws(() => pageAfter(items, null, 0), /positive/);
});
