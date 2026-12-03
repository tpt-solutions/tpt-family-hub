// Family documents: recipes, scans and PDFs, encrypted with the vault key (TPT Solutions, MIT OR Apache-2.0).
// Design: docs/adr/0027-vault-documents.md.
//
// A document's bytes are sealed with the vault key before they leave memory. They are kept as one blob
// (IndexedDB in P2P Mode, sent to paired devices by the photo exchange; Wasabi in Hub Mode). The vault entry,
// sealed in the Yjs document, holds the name, type, size, and blob id. Nothing readable is stored in the clear.

import { putEntry, deleteEntry, listEntries } from './vault.js';
import { MAX_PHOTO_BYTES } from '../album/transfer.js';

export const DOCUMENT_KIND = 'document';
export const DOC_BLOB_PREFIX = 'doc-';
// Same ceiling as a photo transfer (transfer.js). A larger document would not fit the chunk protocol's limit.
export const MAX_DOCUMENT_BYTES = MAX_PHOTO_BYTES;
export const DOCUMENT_TYPES = ['application/pdf', 'image/webp', 'image/jpeg', 'image/png'];
const MAX_NAME_CHARS = 120;

const enc = new TextEncoder();

/** The blob id a document's sealed bytes are stored under. */
export function documentBlobId(entryId) {
  return DOC_BLOB_PREFIX + entryId;
}

/** The Wasabi key for a document's sealed bytes. Random, so the key reveals nothing about the document. */
export function documentHubKey(entryId) {
  return `documents/${documentBlobId(entryId)}.bin`;
}

/** Check a document before it is sealed. Throws a message fit for the user. */
export function validateDocument({ name, mime, size }) {
  const clean = String(name ?? '').trim();
  if (!clean) throw new Error('A document needs a name.');
  if (clean.length > MAX_NAME_CHARS) throw new Error(`The name is longer than ${MAX_NAME_CHARS} characters.`);
  if (!DOCUMENT_TYPES.includes(mime)) throw new Error('Choose a PDF, WebP, JPEG or PNG file.');
  if (!Number.isInteger(size) || size < 1) throw new Error('The file is empty.');
  if (size > MAX_DOCUMENT_BYTES) throw new Error(`The file is larger than ${Math.round(MAX_DOCUMENT_BYTES / 1024 / 1024)} MB.`);
  return { name: clean, mime, size };
}

/** The AAD binds the sealed bytes to their entry, so bytes cannot be swapped between documents. */
function bytesAad(entryId) {
  return enc.encode(`document-bytes:${entryId}`);
}

/**
 * Seal a document's bytes with the vault key.
 * @param {{ mesh: any, vk: Uint8Array, entryId: string, bytes: Uint8Array }} args
 * @returns {Uint8Array}
 */
export function sealDocumentBytes({ mesh, vk, entryId, bytes }) {
  return mesh.vaultSeal(vk, bytesAad(entryId), bytes);
}

/** Open sealed document bytes. Throws if the key or the entry id is wrong. */
export function openDocumentBytes({ mesh, vk, entryId, sealed }) {
  return mesh.vaultOpen(vk, bytesAad(entryId), sealed);
}

/**
 * Record a document in the vault. The bytes must already be sealed and stored under documentBlobId(entryId).
 * @returns {string} the entry id
 */
export function addDocumentEntry(doc, { mesh, vk, entryId, name, mime, size, addedBy, addedAt = Date.now(), storageKey = null }) {
  const clean = validateDocument({ name, mime, size });
  putEntry(doc, {
    mesh,
    vk,
    id: entryId,
    record: {
      kind: DOCUMENT_KIND,
      name: clean.name,
      mime: clean.mime,
      size: clean.size,
      blobId: documentBlobId(entryId),
      storageKey,
      addedBy: addedBy ?? null,
      addedAt,
    },
  });
  return entryId;
}

/** Documents in the vault, newest first. Entries that will not open are left out here (listEntries reports them). */
export function documentsIn(entries) {
  return entries
    .filter((e) => e.kind === DOCUMENT_KIND)
    .sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0) || (a.id < b.id ? -1 : 1));
}

/** Every vault document's blob id, for the photo exchange to fetch from paired devices. */
export function documentBlobIdsFrom(entries) {
  return documentsIn(entries).map((e) => e.blobId);
}

/** Remove a document's vault entry. The caller removes the bytes from storage. */
export function removeDocumentEntry(doc, entryId) {
  deleteEntry(doc, entryId);
}

/** The documents this vault session can read, for display. Requires the unlocked key. */
export function listDocuments(doc, { mesh, vk }) {
  return documentsIn(listEntries(doc, { mesh, vk }));
}
