// Zero-dependency IndexedDB wrapper (TPT Solutions, MIT OR Apache-2.0).
//
// Covers: open (with schema upgrade), transactions, get/put/add/delete,
// getAll, cursor iteration, and blob storage (IndexedDB stores Blob values
// natively, so blobs are ordinary values with a helper for clarity).
//
// Transactions are callback-based. Requests must be issued synchronously
// inside the callback: awaiting unrelated promises inside it would let the
// browser auto-commit the transaction early.

/**
 * @typedef {Object} StoreSpec
 * @property {string} name
 * @property {string} [keyPath]        Inline key path, e.g. "id". Omit for out-of-line keys.
 * @property {boolean} [autoIncrement]
 */

/**
 * @typedef {Object} OpenOptions
 * @property {string} name             Database name.
 * @property {number} version          Schema version. Bump to run the upgrade.
 * @property {StoreSpec[]} stores      Object stores that must exist at this version.
 * @property {IDBFactory} [factory]    Injected IndexedDB factory (tests pass a fake).
 */

/**
 * @param {IDBRequest} request
 * @returns {Promise<any>}
 */
function settle(request) {
  const promise = new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
  // A request whose result the callback ignores must not raise an unhandled
  // rejection. The transaction still reports the failure through `completed`.
  promise.catch(() => {});
  return promise;
}

/**
 * Wait for a transaction to commit. Resolves with `value`.
 * @template T
 * @param {IDBTransaction} tx
 * @param {T} value
 * @returns {Promise<T>}
 */
function completed(tx, value) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(value);
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

/**
 * Typed handle for one object store inside a transaction.
 * Every method returns a promise for that request's result.
 */
class StoreHandle {
  /** @param {IDBObjectStore} store */
  constructor(store) {
    this.store = store;
  }
  get(key) {
    return settle(this.store.get(key));
  }
  getAll(query) {
    return settle(this.store.getAll(query));
  }
  put(value, key) {
    return settle(key === undefined ? this.store.put(value) : this.store.put(value, key));
  }
  add(value, key) {
    return settle(key === undefined ? this.store.add(value) : this.store.add(value, key));
  }
  delete(key) {
    return settle(this.store.delete(key));
  }
  count(query) {
    return settle(this.store.count(query));
  }
  clear() {
    return settle(this.store.clear());
  }
}

/**
 * Transaction-scoped access to several stores.
 */
export class TransactionHandle {
  /** @param {IDBTransaction} tx */
  constructor(tx) {
    this.tx = tx;
  }
  /** @param {string} name @returns {StoreHandle} */
  store(name) {
    return new StoreHandle(this.tx.objectStore(name));
  }
}

/**
 * An opened database. Create with `openDatabase`.
 */
export class Database {
  /** @param {IDBDatabase} idb */
  constructor(idb) {
    this.idb = idb;
  }

  get name() {
    return this.idb.name;
  }

  get storeNames() {
    return Array.from(this.idb.objectStoreNames);
  }

  /**
   * Run `fn` inside one transaction. `fn` runs synchronously and returns a
   * value; the returned promise resolves with that value once the
   * transaction commits, and rejects if it fails or aborts.
   *
   * @template T
   * @param {string|string[]} storeNames
   * @param {'readonly'|'readwrite'} mode
   * @param {(tx: TransactionHandle) => T} fn
   * @returns {Promise<T>}
   */
  transaction(storeNames, mode, fn) {
    const names = Array.isArray(storeNames) ? storeNames : [storeNames];
    let tx;
    try {
      tx = this.idb.transaction(names, mode);
    } catch (err) {
      return Promise.reject(err);
    }
    const handle = new TransactionHandle(tx);
    let result;
    try {
      result = fn(handle);
    } catch (err) {
      try {
        tx.abort();
      } catch {
        // Already finished; nothing to abort.
      }
      return Promise.reject(err);
    }
    // Subscribe to the request results and the commit together, so a failed
    // request is handled even though the transaction has not committed yet.
    return Promise.all([completed(tx, undefined), Promise.resolve(result)]).then(([, value]) => value);
  }

  /** @param {string} store @param {IDBValidKey} key */
  get(store, key) {
    return this.transaction(store, 'readonly', (t) => t.store(store).get(key));
  }

  /** @param {string} store @param {any} value @param {IDBValidKey} [key] */
  put(store, value, key) {
    return this.transaction(store, 'readwrite', (t) => t.store(store).put(value, key));
  }

  /** @param {string} store @param {any} value @param {IDBValidKey} [key] */
  add(store, value, key) {
    return this.transaction(store, 'readwrite', (t) => t.store(store).add(value, key));
  }

  /** @param {string} store @param {IDBValidKey} key */
  delete(store, key) {
    return this.transaction(store, 'readwrite', (t) => t.store(store).delete(key));
  }

  /** @param {string} store */
  getAll(store) {
    return this.transaction(store, 'readonly', (t) => t.store(store).getAll());
  }

  /**
   * Walk a store with a cursor in one readonly transaction. The callback is
   * synchronous. Return `false` from it to stop early.
   *
   * @param {string} store
   * @param {(value: any, key: IDBValidKey) => boolean|void} visit
   * @param {{ query?: IDBKeyRange, direction?: IDBCursorDirection }} [options]
   * @returns {Promise<void>}
   */
  iterate(store, visit, options = {}) {
    return new Promise((resolve, reject) => {
      const tx = this.idb.transaction(store, 'readonly');
      const request = tx.objectStore(store).openCursor(options.query, options.direction);
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        if (visit(cursor.value, cursor.key) === false) return;
        cursor.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('cursor transaction aborted'));
    });
  }

  /** Store a Blob (or ArrayBuffer) under `key` in `store`. */
  putBlob(store, key, blob) {
    return this.put(store, blob, key);
  }

  /** Read a Blob back. Resolves with `undefined` when the key is missing. */
  getBlob(store, key) {
    return this.get(store, key);
  }

  close() {
    this.idb.close();
  }
}

/**
 * Open (and if needed upgrade) a database.
 *
 * Each store in `stores` is created when missing. Existing stores are left
 * alone, so bumping `version` is additive. Removing or renaming stores needs a
 * dedicated migration, which the caller must write.
 *
 * @param {OpenOptions} options
 * @returns {Promise<Database>}
 */
export function openDatabase({ name, version, stores, factory = globalThis.indexedDB }) {
  if (!factory) {
    return Promise.reject(new Error('IndexedDB is not available in this environment'));
  }
  return new Promise((resolve, reject) => {
    const request = factory.open(name, version);
    request.onupgradeneeded = () => {
      const idb = request.result;
      for (const spec of stores) {
        if (!idb.objectStoreNames.contains(spec.name)) {
          idb.createObjectStore(spec.name, {
            keyPath: spec.keyPath ?? null,
            autoIncrement: spec.autoIncrement ?? false,
          });
        }
      }
    };
    request.onsuccess = () => resolve(new Database(request.result));
    request.onerror = () => reject(request.error ?? new Error(`Could not open database ${name}`));
    request.onblocked = () =>
      reject(new Error(`Database ${name} is blocked by another open tab; close other tabs and retry`));
  });
}
