// Family documents inside the unlocked vault: add a file, open it, delete it. Every byte is sealed with the vault key first.
import { useEffect, useState } from 'preact/hooks';
import { newMessageId } from '../lib/chat/model.js';
import { formatBytes } from '../lib/db/usage.js';
import { BLOB_STORE, downloadFromHub, uploadBytesToHub } from '../lib/album/storage.js';
import {
  DOCUMENT_TYPES,
  MAX_DOCUMENT_BYTES,
  addDocumentEntry,
  documentBlobId,
  documentHubKey,
  documentsIn,
  openDocumentBytes,
  removeDocumentEntry,
  sealDocumentBytes,
} from '../lib/vault/documents.js';

const SEALED_TYPE = 'application/octet-stream';

/**
 * @param {{
 *   doc: import('yjs').Doc,
 *   mesh: any,
 *   vk: Uint8Array,
 *   entries: object[],
 *   db: { getBlob: Function, putBlob: Function, delete: Function },
 *   hub: { base: string, room: string, fetch?: typeof fetch } | null,
 *   identity: { deviceId: string, name: string },
 *   arrivals: number,
 *   onWantedIds: (blobIds: string[]) => void,
 * }} props
 */
export function DocumentsPanel({ doc, mesh, vk, entries, db, hub, identity, arrivals, onWantedIds }) {
  const docs = documentsIn(entries);
  const [file, setFile] = useState(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [held, setHeld] = useState(new Set());
  const [opened, setOpened] = useState(null); // { id, url, name }

  // Tell the photo exchange which document bytes to fetch from paired devices. Cleared when this panel goes away (lock).
  const wantedKey = docs.map((d) => d.blobId).join('|');
  useEffect(() => {
    onWantedIds(docs.map((d) => d.blobId));
    return () => onWantedIds([]);
  }, [wantedKey]);

  // Which documents this device holds. Rechecked when the list changes or a photo or document arrives.
  useEffect(() => {
    let cancelled = false;
    Promise.all(docs.map((d) => db.getBlob(BLOB_STORE, d.blobId).catch(() => undefined).then((b) => (b ? d.id : null))))
      .then((ids) => {
        if (!cancelled) setHeld(new Set(ids.filter(Boolean)));
      });
    return () => {
      cancelled = true;
    };
  }, [wantedKey, arrivals]);

  useEffect(() => () => opened?.url && URL.revokeObjectURL(opened.url), [opened]);

  function hubCtx() {
    return hub ? { base: hub.base, room: hub.room, device: identity.deviceId, fetch: hub.fetch } : null;
  }

  async function add(e) {
    e.preventDefault();
    if (!file) return;
    setError('');
    setBusy(true);
    try {
      if (file.size > MAX_DOCUMENT_BYTES) throw new Error(`The file is larger than ${formatBytes(MAX_DOCUMENT_BYTES)}.`);
      if (!DOCUMENT_TYPES.includes(file.type)) throw new Error('Choose a PDF, WebP, JPEG or PNG file.');
      const entryId = newMessageId();
      const bytes = new Uint8Array(await file.arrayBuffer());
      const sealed = sealDocumentBytes({ mesh, vk, entryId, bytes });
      let storageKey = null;
      if (hub) storageKey = await uploadBytesToHub(hubCtx(), documentHubKey(entryId), new Blob([sealed], { type: SEALED_TYPE }), SEALED_TYPE);
      await db.putBlob(BLOB_STORE, documentBlobId(entryId), new Blob([sealed], { type: SEALED_TYPE }));
      addDocumentEntry(doc, {
        mesh,
        vk,
        entryId,
        name: name.trim() || file.name,
        mime: file.type,
        size: bytes.length,
        addedBy: identity.name || 'Family member',
        storageKey,
      });
      setFile(null);
      setName('');
      e.target.reset?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function open(d) {
    setError('');
    setBusy(true);
    try {
      let sealed = await db.getBlob(BLOB_STORE, d.blobId).catch(() => undefined);
      if (!sealed && d.storageKey && hub) {
        sealed = await downloadFromHub(hubCtx(), d.storageKey);
      }
      if (!sealed) throw new Error('This document is not on this device yet. It arrives when a paired device is connected.');
      const bytes = openDocumentBytes({ mesh, vk, entryId: d.id, sealed: new Uint8Array(await sealed.arrayBuffer()) });
      const url = URL.createObjectURL(new Blob([bytes], { type: d.mime }));
      setOpened((prev) => {
        if (prev?.url) URL.revokeObjectURL(prev.url);
        return { id: d.id, url, name: d.name };
      });
    } catch (err) {
      setError(err.message || 'This document could not be opened.');
    } finally {
      setBusy(false);
    }
  }

  async function remove(d) {
    setError('');
    removeDocumentEntry(doc, d.id);
    await db.delete(BLOB_STORE, d.blobId).catch(() => {});
    if (opened?.id === d.id) setOpened(null);
  }

  return (
    <section class="vault-documents" aria-labelledby="vault-docs-title">
      <h3 id="vault-docs-title">Family documents</h3>
      <p class="meta">Recipes, scans and PDFs, up to {formatBytes(MAX_DOCUMENT_BYTES)}. Each file is encrypted before it is stored or sent.</p>
      {error && <p class="error" role="alert">{error}</p>}

      <ul class="list-items" aria-label="Documents">
        {docs.length === 0 && <li class="muted">No documents yet.</li>}
        {docs.map((d) => (
          <li key={d.id} class="list-item">
            <span class="item-text">
              <strong>{d.name}</strong> · {formatBytes(d.size)}
              <span class="meta">
                {' '}· {held.has(d.id) ? 'on this device' : d.storageKey && hub ? 'in the family hub' : 'not on this device yet'}
              </span>
            </span>
            <button type="button" class="ghost" disabled={busy} onClick={() => open(d)}>
              Open
            </button>
            <button type="button" class="ghost" onClick={() => remove(d)}>
              Delete
            </button>
          </li>
        ))}
      </ul>

      {opened && (
        <p class="meta">
          <a href={opened.url} download={opened.name}>Save “{opened.name}”</a>{' '}
          <button type="button" class="ghost" onClick={() => setOpened(null)}>Close</button>
        </p>
      )}

      <form class="row" onSubmit={add}>
        <label for="doc-file">Add a document</label>
        <input
          id="doc-file"
          type="file"
          accept={DOCUMENT_TYPES.join(',')}
          onChange={(e) => {
            const f = e.currentTarget.files?.[0] ?? null;
            setFile(f);
            if (f && !name) setName(f.name);
          }}
        />
        <label for="doc-name" class="sr-only">Name</label>
        <input id="doc-name" maxLength={120} value={name} placeholder="Name" onInput={(e) => setName(e.currentTarget.value)} />
        <button type="submit" disabled={!file || busy}>Add</button>
      </form>
    </section>
  );
}
