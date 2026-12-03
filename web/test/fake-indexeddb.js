// In-house fake of the IndexedDB subset used by src/lib/db/indexeddb.js.
// TPT Solutions, MIT OR Apache-2.0. Written in-house because fake-indexeddb
// is Apache-2.0 (see docs/adr/0010-indexeddb-test-double.md).
//
// Behaviour modelled: async requests, transactions that commit once their
// requests settle, abort rollback, keyPath and autoIncrement, cursors with
// direction, and ConstraintError on duplicate add. It is not a browser
// implementation and does not model quota, versionchange blocking, or indexes.

function compareKeys(a, b) {
  const rank = (k) => (typeof k === 'number' ? 0 : typeof k === 'string' ? 1 : 2);
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

class FakeRequest {
  constructor() {
    this.result = undefined;
    this.error = null;
    this.onsuccess = null;
    this.onerror = null;
  }
}

class FakeStore {
  constructor(tx, record) {
    this.tx = tx;
    this.record = record;
    this.name = record.name;
    this.keyPath = record.keyPath;
    this.autoIncrement = record.autoIncrement;
  }

  /** Queue an operation; `op` runs asynchronously inside the transaction. */
  _queue(op) {
    const req = new FakeRequest();
    this.tx._enqueue(req, op);
    return req;
  }

  _keyFor(value, key) {
    if (this.keyPath !== null) {
      if (key !== undefined) {
        throw Object.assign(new Error('Key supplied for store with keyPath'), { name: 'DataError' });
      }
      const k = value?.[this.keyPath];
      if (k === undefined) {
        if (this.autoIncrement) return { auto: true };
        throw Object.assign(new Error('Missing key path value'), { name: 'DataError' });
      }
      return { key: k };
    }
    if (key === undefined) {
      if (this.autoIncrement) return { auto: true };
      throw Object.assign(new Error('No key provided'), { name: 'DataError' });
    }
    return { key };
  }

  _find(key) {
    return this.record.rows.findIndex((row) => compareKeys(row.key, key) === 0);
  }

  _insert(value, key, { overwrite }) {
    const spec = this._keyFor(value, key);
    let finalKey = spec.key;
    if (spec.auto) {
      finalKey = this.record.nextKey++;
      if (this.keyPath !== null) {
        value = { ...value, [this.keyPath]: finalKey };
      }
    } else if (typeof finalKey === 'number' && this.autoIncrement && finalKey >= this.record.nextKey) {
      this.record.nextKey = finalKey + 1;
    }
    const idx = this._find(finalKey);
    if (idx >= 0) {
      if (!overwrite) {
        throw Object.assign(new Error('Key already exists'), { name: 'ConstraintError' });
      }
      this.record.rows[idx] = { key: finalKey, value };
    } else {
      this.record.rows.push({ key: finalKey, value });
      this.record.rows.sort((a, b) => compareKeys(a.key, b.key));
    }
    return finalKey;
  }

  _matches(key, query) {
    if (query === undefined || query === null) return true;
    if (query && typeof query === 'object' && 'lower' in query) {
      const lowerOk = query.lowerOpen ? compareKeys(key, query.lower) > 0 : compareKeys(key, query.lower) >= 0;
      const upperOk =
        query.upper === undefined
          ? true
          : query.upperOpen
            ? compareKeys(key, query.upper) < 0
            : compareKeys(key, query.upper) <= 0;
      return lowerOk && upperOk;
    }
    return compareKeys(key, query) === 0;
  }

  get(key) {
    return this._queue(() => {
      const idx = this._find(key);
      return idx >= 0 ? this.record.rows[idx].value : undefined;
    });
  }

  getAll(query) {
    return this._queue(() => this.record.rows.filter((r) => this._matches(r.key, query)).map((r) => r.value));
  }

  put(value, key) {
    return this._queue(() => this._insert(value, key, { overwrite: true }));
  }

  add(value, key) {
    return this._queue(() => this._insert(value, key, { overwrite: false }));
  }

  delete(key) {
    return this._queue(() => {
      const idx = this._find(key);
      if (idx >= 0) this.record.rows.splice(idx, 1);
      return undefined;
    });
  }

  count(query) {
    return this._queue(() => this.record.rows.filter((r) => this._matches(r.key, query)).length);
  }

  clear() {
    return this._queue(() => {
      this.record.rows.length = 0;
      return undefined;
    });
  }

  openCursor(query, direction = 'next') {
    const req = new FakeRequest();
    const rows = () => {
      let list = this.record.rows.filter((r) => this._matches(r.key, query));
      if (direction === 'prev' || direction === 'prevunique') list = list.slice().reverse();
      return list;
    };
    const snapshot = { list: null, i: 0 };
    this.tx._enqueue(req, () => {
      snapshot.list = rows();
      return undefined;
    }, () => {
      const cursor = {
        get key() {
          return snapshot.list[snapshot.i]?.key;
        },
        get value() {
          return snapshot.list[snapshot.i]?.value;
        },
        continue: () => {
          snapshot.i += 1;
          this.tx._enqueue(req, () => undefined, () => {
            req.result = snapshot.i < snapshot.list.length ? cursor : null;
            req.onsuccess?.({ target: req });
          });
        },
      };
      req.result = snapshot.list.length ? cursor : null;
      req.onsuccess?.({ target: req });
    });
    return req;
  }
}

class FakeTransaction {
  constructor(db, names, mode) {
    this.db = db;
    this.names = names;
    this.mode = mode;
    this.error = null;
    this.oncomplete = null;
    this.onerror = null;
    this.onabort = null;
    this._pending = 0;
    this._done = false;
    this._undo = [];
    this._scheduleCheck();
  }

  objectStore(name) {
    if (!this.names.includes(name)) {
      throw Object.assign(new Error(`Store ${name} not in transaction scope`), { name: 'NotFoundError' });
    }
    return new FakeStore(this, this.db._stores.get(name));
  }

  abort() {
    if (this._done) return;
    this._done = true;
    for (const undo of this._undo.reverse()) undo();
    setTimeout(() => this.onabort?.({ target: this }), 0);
  }

  _enqueue(req, op, after) {
    this._pending += 1;
    setTimeout(() => {
      if (this._done) return;
      try {
        const snapshotRows = this.db._snapshot();
        const result = op();
        this._undo.push(() => this.db._restore(snapshotRows));
        req.result = result;
        if (after) {
          after();
        } else {
          req.onsuccess?.({ target: req });
        }
      } catch (err) {
        req.error = err;
        this._fail(err, req);
      }
      this._pending -= 1;
      this._scheduleCheck();
    }, 0);
  }

  _fail(err, req) {
    if (this._done) return;
    this._done = true;
    this.error = err;
    req.onerror?.({ target: req });
    for (const undo of this._undo.reverse()) undo();
    setTimeout(() => this.onerror?.({ target: this }), 0);
  }

  _scheduleCheck() {
    setTimeout(() => {
      if (this._done || this._pending > 0) return;
      this._done = true;
      this.oncomplete?.({ target: this });
    }, 0);
  }
}

class FakeDatabase {
  constructor(name) {
    this.name = name;
    this._stores = new Map();
    this.version = 0;
    this._closed = false;
  }

  get objectStoreNames() {
    const names = Array.from(this._stores.keys());
    return Object.assign(names, { contains: (n) => this._stores.has(n) });
  }

  createObjectStore(name, options = {}) {
    if (this._stores.has(name)) {
      throw Object.assign(new Error(`Store ${name} exists`), { name: 'ConstraintError' });
    }
    this._stores.set(name, {
      name,
      keyPath: options.keyPath ?? null,
      autoIncrement: !!options.autoIncrement,
      nextKey: 1,
      rows: [],
    });
  }

  transaction(names, mode = 'readonly') {
    const list = Array.isArray(names) ? names : [names];
    for (const n of list) {
      if (!this._stores.has(n)) {
        throw Object.assign(new Error(`No store ${n}`), { name: 'NotFoundError' });
      }
    }
    return new FakeTransaction(this, list, mode);
  }

  _snapshot() {
    const copy = new Map();
    for (const [k, rec] of this._stores) {
      copy.set(k, { rows: rec.rows.slice(), nextKey: rec.nextKey });
    }
    return copy;
  }

  _restore(snapshot) {
    for (const [k, saved] of snapshot) {
      const rec = this._stores.get(k);
      rec.rows = saved.rows;
      rec.nextKey = saved.nextKey;
    }
  }

  close() {
    this._closed = true;
  }
}

/**
 * A factory with the same shape as `indexedDB`: `open(name, version)` returns
 * a request that fires `onupgradeneeded` then `onsuccess`.
 */
export class FakeIDBFactory {
  constructor() {
    /** @type {Map<string, FakeDatabase>} */
    this.databases = new Map();
  }

  open(name, version = 1) {
    const req = new FakeRequest();
    setTimeout(() => {
      let db = this.databases.get(name);
      const isNew = !db;
      if (!db) {
        db = new FakeDatabase(name);
        this.databases.set(name, db);
      }
      req.result = db;
      if (version < db.version) {
        req.error = Object.assign(new Error('Requested version is lower'), { name: 'VersionError' });
        req.onerror?.({ target: req });
        return;
      }
      if (version > db.version || isNew) {
        db.version = version;
        req.onupgradeneeded?.({ target: req, oldVersion: 0, newVersion: version });
      }
      req.onsuccess?.({ target: req });
    }, 0);
    return req;
  }

  deleteDatabase(name) {
    this.databases.delete(name);
  }
}
