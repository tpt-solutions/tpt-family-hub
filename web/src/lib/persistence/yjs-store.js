// Persists a Yjs document through our IndexedDB wrapper (TPT Solutions, MIT OR Apache-2.0).
//
// Layout:
//   store "updates"   autoIncrement key -> Uint8Array update (append-only log)
//   store "snapshots" key "latest"      -> { upTo, data }, where upTo is the highest
//                                          update key folded into data
//
// Load    = apply the snapshot, then replay every update with key > upTo.
// Compact = encode the full state as the new snapshot and delete the updates
//           it covers, in one transaction. An interrupted compaction leaves the
//           old snapshot and log intact.

import * as Y from 'yjs';

export const UPDATES_STORE = 'updates';
export const SNAPSHOTS_STORE = 'snapshots';
export const SNAPSHOT_KEY = 'latest';

/** Origin tag for updates applied while loading, so they are not written back. */
const LOAD_ORIGIN = Symbol('tpt-persist-load');

/**
 * Attach a persistence layer to a Y.Doc. Loads what is stored first, then
 * appends every local or remote update to the log.
 *
 * @param {import('../db/indexeddb.js').Database} db
 * @param {Y.Doc} doc
 * @param {{ compactEvery?: number }} [options] Compact after this many appended updates.
 * @returns {Promise<{ flush: () => Promise<void>, compact: () => Promise<void>, detach: () => void, replayed: number }>}
 */
export async function persistDoc(db, doc, { compactEvery = 200 } = {}) {
  const { replayed } = await loadInto(db, doc);
  let appended = replayed;
  let chain = Promise.resolve();

  const onUpdate = (update, origin) => {
    if (origin === LOAD_ORIGIN) return;
    const copy = new Uint8Array(update);
    chain = chain.then(() => db.add(UPDATES_STORE, copy));
    appended += 1;
    if (appended >= compactEvery) {
      appended = 0;
      chain = chain.then(() => compact(db, doc));
    }
  };
  doc.on('update', onUpdate);

  return {
    replayed,
    flush: () => chain,
    compact: async () => {
      await chain;
      await compact(db, doc);
    },
    detach: () => doc.off('update', onUpdate),
  };
}

/**
 * Apply the stored snapshot and update log to `doc`.
 * @returns {Promise<{ replayed: number }>}
 */
async function loadInto(db, doc) {
  const snapshot = await db.get(SNAPSHOTS_STORE, SNAPSHOT_KEY);
  const upTo = snapshot ? snapshot.upTo : 0;
  if (snapshot) {
    Y.applyUpdate(doc, snapshot.data, LOAD_ORIGIN);
  }
  const pending = [];
  await db.iterate(UPDATES_STORE, (value, key) => {
    if (key > upTo) pending.push(value);
  });
  Y.transact(
    doc,
    () => {
      for (const update of pending) Y.applyUpdate(doc, update);
    },
    LOAD_ORIGIN,
  );
  return { replayed: pending.length };
}

/**
 * Fold all stored updates into a new snapshot and delete the covered updates.
 * Updates appended after the scan get keys above `upTo` and survive.
 *
 * @param {import('../db/indexeddb.js').Database} db
 * @param {Y.Doc} doc
 */
export async function compact(db, doc) {
  const keys = [];
  await db.iterate(UPDATES_STORE, (_value, key) => {
    keys.push(key);
  });
  const upTo = keys.length ? keys[keys.length - 1] : 0;
  const data = Y.encodeStateAsUpdate(doc);
  await db.transaction([UPDATES_STORE, SNAPSHOTS_STORE], 'readwrite', (t) => {
    t.store(SNAPSHOTS_STORE).put({ upTo, data }, SNAPSHOT_KEY);
    const log = t.store(UPDATES_STORE);
    for (const key of keys) log.delete(key);
  });
}
