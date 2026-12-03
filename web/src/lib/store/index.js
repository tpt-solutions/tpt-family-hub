// The app's local database: one IndexedDB file holding the shared Yjs document (TPT Solutions, MIT OR Apache-2.0).

import * as Y from 'yjs';
import { openDatabase } from '../db/indexeddb.js';
import { persistDoc, UPDATES_STORE, SNAPSHOTS_STORE } from '../persistence/yjs-store.js';
import { evaluateEviction } from '../db/quota.js';
import { BLOB_STORE } from '../album/storage.js';

export const DB_NAME = 'tpt-family-hub';
// Version 2 added the blobs store for album photos. Existing stores are kept on upgrade.
export const DB_VERSION = 2;
export const META_STORE = 'meta';
export const WRITTEN_FLAG_KEY = 'tpt.dataWritten';

/**
 * Open the local store, load the Yjs document, and check for browser eviction.
 *
 * Eviction check: once data has been written, `tpt.dataWritten` is set in localStorage and an
 * 'installed' record is kept in the meta store. If the flag is set but the record is gone, the
 * browser cleared IndexedDB, and `evicted` is true.
 *
 * @param {{ factory?: IDBFactory, storage?: Storage|null }} [options]
 */
export async function openAppStore({ factory = globalThis.indexedDB, storage = globalThis.localStorage } = {}) {
  const db = await openDatabase({
    name: DB_NAME,
    version: DB_VERSION,
    factory,
    stores: [
      { name: UPDATES_STORE, autoIncrement: true },
      { name: SNAPSHOTS_STORE },
      { name: META_STORE },
      { name: BLOB_STORE },
    ],
  });

  const installed = await db.get(META_STORE, 'installed');
  const flagSet = storage?.getItem(WRITTEN_FLAG_KEY) === '1';
  const { evicted } = evaluateEviction({ flagSet, installedRecordPresent: Boolean(installed) });

  const doc = new Y.Doc();
  const persist = await persistDoc(db, doc);

  // Placeholder shared state for Phase 1: counts app opens, so persistence is visible on reload.
  const opens = (installed?.opens ?? 0) + 1;
  doc.getMap('app').set('opens', opens);
  await persist.flush();
  await db.put(META_STORE, { opens, installedAt: installed?.installedAt ?? Date.now() }, 'installed');
  storage?.setItem(WRITTEN_FLAG_KEY, '1');

  return { db, doc, persist, evicted, opens };
}
