import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import * as Y from 'yjs';
import * as mesh from 'tpt-family-mesh-core';
import { setupVault } from '../src/lib/vault/vault.js';
import {
  MAX_DOCUMENT_BYTES,
  DOC_BLOB_PREFIX,
  validateDocument,
  documentBlobId,
  documentHubKey,
  sealDocumentBytes,
  openDocumentBytes,
  addDocumentEntry,
  listDocuments,
  documentBlobIdsFrom,
  removeDocumentEntry,
} from '../src/lib/vault/documents.js';

const here = dirname(fileURLToPath(import.meta.url));
const wasmBytes = readFileSync(join(here, '..', 'node_modules', 'tpt-family-mesh-core', 'tpt_family_mesh_bg.wasm'));
mesh.initSync({ module: wasmBytes });

const PASS = 'orange lamp river 2026';

function vaultDoc() {
  const doc = new Y.Doc();
  const vk = setupVault(doc, { mesh, passphrase: PASS });
  return { doc, vk };
}

test('validateDocument accepts the allowed types and refuses the rest', () => {
  assert.deepEqual(validateDocument({ name: '  Nan’s scones  ', mime: 'application/pdf', size: 1200 }), {
    name: 'Nan’s scones',
    mime: 'application/pdf',
    size: 1200,
  });
  assert.throws(() => validateDocument({ name: '', mime: 'application/pdf', size: 1 }), /needs a name/);
  assert.throws(() => validateDocument({ name: 'x'.repeat(121), mime: 'application/pdf', size: 1 }), /longer than 120/);
  assert.throws(() => validateDocument({ name: 'a', mime: 'text/html', size: 1 }), /Choose a PDF/);
  assert.throws(() => validateDocument({ name: 'a', mime: 'application/pdf', size: 0 }), /empty/);
  assert.throws(() => validateDocument({ name: 'a', mime: 'application/pdf', size: MAX_DOCUMENT_BYTES + 1 }), /larger than/);
});

test('sealed document bytes open only with the vault key and their own entry id', () => {
  const { vk } = vaultDoc();
  const bytes = new TextEncoder().encode('Grandma’s pavlova: 4 egg whites, 1 cup sugar');
  const sealed = sealDocumentBytes({ mesh, vk, entryId: 'e1', bytes });
  assert.notDeepEqual(sealed, bytes);
  assert.deepEqual(openDocumentBytes({ mesh, vk, entryId: 'e1', sealed }), bytes);
  // A different entry id (the AAD) must not open the bytes, so they cannot be moved between entries.
  assert.throws(() => openDocumentBytes({ mesh, vk, entryId: 'e2', sealed }));
  // Another vault's key must not open them either.
  const other = vaultDoc();
  assert.throws(() => openDocumentBytes({ mesh, vk: other.vk, entryId: 'e1', sealed }));
});

test('a document entry lists its name, type and size, and no plaintext name is stored in the document', () => {
  const { doc, vk } = vaultDoc();
  addDocumentEntry(doc, {
    mesh,
    vk,
    entryId: 'doc-id-1',
    name: 'Secret scone recipe',
    mime: 'application/pdf',
    size: 2048,
    addedBy: 'Mum',
    addedAt: 1000,
  });
  const listed = listDocuments(doc, { mesh, vk });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].name, 'Secret scone recipe');
  assert.equal(listed[0].mime, 'application/pdf');
  assert.equal(listed[0].size, 2048);
  assert.equal(listed[0].blobId, documentBlobId('doc-id-1'));
  assert.equal(listed[0].storageKey, null);
  // The document itself (what a relay or the hub receives) does not contain the name.
  const wire = Buffer.from(Y.encodeStateAsUpdate(doc)).toString('latin1');
  assert.equal(wire.includes('Secret scone recipe'), false);
  assert.equal(wire.includes('application/pdf'), false);
});

test('documents list newest first, and their blob ids feed the exchange', () => {
  const { doc, vk } = vaultDoc();
  addDocumentEntry(doc, { mesh, vk, entryId: 'old', name: 'Old', mime: 'image/png', size: 10, addedAt: 1 });
  addDocumentEntry(doc, { mesh, vk, entryId: 'new', name: 'New', mime: 'image/png', size: 10, addedAt: 9 });
  const entries = listDocuments(doc, { mesh, vk });
  assert.deepEqual(entries.map((d) => d.id), ['new', 'old']);
  assert.deepEqual(documentBlobIdsFrom(entries), [DOC_BLOB_PREFIX + 'new', DOC_BLOB_PREFIX + 'old']);
});

test('removing a document removes its entry from the vault', () => {
  const { doc, vk } = vaultDoc();
  addDocumentEntry(doc, { mesh, vk, entryId: 'gone', name: 'Gone', mime: 'application/pdf', size: 5 });
  removeDocumentEntry(doc, 'gone');
  assert.deepEqual(listDocuments(doc, { mesh, vk }), []);
});

test('a document locked out of a device without the key is not listed as readable', () => {
  const { doc, vk } = vaultDoc();
  addDocumentEntry(doc, { mesh, vk, entryId: 'x', name: 'X', mime: 'application/pdf', size: 5 });
  const wrong = vaultDoc();
  // Reading with another key yields no readable documents (the entry is reported as an error and left out).
  assert.deepEqual(listDocuments(doc, { mesh, vk: wrong.vk }), []);
});

test('the hub key is random per entry and carries no document name', () => {
  const key = documentHubKey('abc-123');
  assert.equal(key, 'documents/doc-abc-123.bin');
  assert.equal(key.includes('Scone'), false);
});
