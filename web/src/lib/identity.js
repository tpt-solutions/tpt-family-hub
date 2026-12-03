// This device's identity: an X25519 keypair plus a display name (TPT Solutions, MIT OR Apache-2.0).
// The keypair is created once and kept in the IndexedDB meta store. The public key (hex) is the
// device id used in rooms, DM keys and chat authorship. The private key never leaves the device.

import { bytesToHex } from './chat/dm.js';

export const IDENTITY_KEY = 'identity';

/**
 * Load this device's identity, creating the keypair on first run.
 * @param {{ db: { get: Function, put: Function }, mesh: { generateKeypair: Function } }} args
 * @returns {Promise<{ privateKey: Uint8Array, publicKey: Uint8Array, deviceId: string, name: string }>}
 */
export async function loadOrCreateIdentity({ db, mesh, metaStore = 'meta' }) {
  const stored = await db.get(metaStore, IDENTITY_KEY);
  if (stored) {
    return finish(stored);
  }
  const kp = mesh.generateKeypair();
  const record = {
    privateKey: new Uint8Array(kp.private),
    publicKey: new Uint8Array(kp.public),
    name: '',
  };
  await db.put(metaStore, record, IDENTITY_KEY);
  return finish(record);
}

/** Change the display name shown to other family members. */
export async function setDisplayName({ db, identity, name, metaStore = 'meta' }) {
  const trimmed = String(name ?? '').trim().slice(0, 40);
  if (!trimmed) throw new Error('Name is empty.');
  const record = {
    privateKey: identity.privateKey,
    publicKey: identity.publicKey,
    name: trimmed,
  };
  await db.put(metaStore, record, IDENTITY_KEY);
  return finish(record);
}

function finish(record) {
  return {
    privateKey: record.privateKey,
    publicKey: record.publicKey,
    deviceId: bytesToHex(record.publicKey),
    name: record.name ?? '',
  };
}
