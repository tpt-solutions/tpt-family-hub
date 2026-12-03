// Backup and restore: a JSON file with the family document and local settings (TPT Solutions, MIT OR Apache-2.0).
// Rules: docs/adr/0024-presence-backup-reliability.md.
//
// What is in the file: the Yjs document (chat, lists, calendar, the vault as ciphertext), and the
// meta records except the device identity. What is NOT in the file: the device's private key. A
// restore on a new device therefore creates a new identity, and that device has to be added to the
// family again (by Magic Link, or by a room code). The vault stays encrypted: its passphrase is still
// needed to open it, and the file does not contain the vault key.

import * as Y from 'yjs';
import { bytesToBase64, base64ToBytes } from '../chat/dm.js';

export const BACKUP_FORMAT = 'tpt-family-hub-backup';
export const BACKUP_VERSION = 1;
export const EXCLUDED_META_KEYS = ['identity'];

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

function encodeValue(value) {
  if (value instanceof Uint8Array) return { $bytes: bytesToBase64(value) };
  return value;
}

function decodeValue(value) {
  if (value && typeof value === 'object' && typeof value.$bytes === 'string') return base64ToBytes(value.$bytes);
  return value;
}

/**
 * Build the backup file contents.
 * @param {{ doc: Y.Doc, db?: { iterate: Function } | null, metaStore?: string, now?: number }} args
 * @returns {string} JSON text
 */
export async function exportBackup({ doc, db = null, metaStore = 'meta', now = Date.now() }) {
  const meta = [];
  if (db) {
    await db.iterate(metaStore, (value, key) => {
      if (!EXCLUDED_META_KEYS.includes(String(key))) meta.push({ key: String(key), value: encodeValue(value) });
    });
  }
  return JSON.stringify(
    {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: new Date(now).toISOString(),
      document: bytesToBase64(Y.encodeStateAsUpdate(doc)),
      meta,
      notes: [
        'The device identity (its private key) is not in this file. A restore creates a new identity on the new device, which must be added to the family again.',
        'The vault is stored encrypted. Its passphrase is needed to open it; this file does not contain the vault key.',
      ],
    },
    null,
    2,
  );
}

/**
 * Check and read a backup file. Nothing is applied here: the caller persists the returned state.
 * @param {string} text
 * @returns {{ update: Uint8Array, meta: { key: string, value: any }[], exportedAt: string }}
 */
export function importBackup(text) {
  let parsed;
  try {
    parsed = JSON.parse(String(text));
  } catch {
    throw new Error('This file is not a tpt-family-hub backup (it is not valid JSON).');
  }
  if (!parsed || parsed.format !== BACKUP_FORMAT) throw new Error('This file is not a tpt-family-hub backup.');
  if (parsed.version !== BACKUP_VERSION) {
    throw new Error(`Backup version ${parsed.version} is not supported by this app (supports ${BACKUP_VERSION}).`);
  }
  const document = String(parsed.document ?? '');
  if (!BASE64.test(document) || document.length % 4 !== 0) throw new Error('The backup document is damaged (not valid base64).');
  let bytes;
  try {
    bytes = base64ToBytes(document);
  } catch {
    throw new Error('The backup document is damaged (not valid base64).');
  }
  // Apply to a scratch document: a damaged Yjs update fails here, before anything is replaced.
  const check = new Y.Doc();
  try {
    Y.applyUpdate(check, bytes);
  } catch {
    throw new Error('The backup document is damaged (it is not a valid document).');
  }
  const meta = (Array.isArray(parsed.meta) ? parsed.meta : [])
    .filter((r) => r && typeof r.key === 'string' && !EXCLUDED_META_KEYS.includes(r.key))
    .map((r) => ({ key: r.key, value: decodeValue(r.value) }));
  return { update: Y.encodeStateAsUpdate(check), meta, exportedAt: String(parsed.exportedAt ?? '') };
}
