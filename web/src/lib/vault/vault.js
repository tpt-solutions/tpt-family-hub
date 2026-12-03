// Family vault: passphrase, vault key, device admission, and entries (TPT Solutions, MIT OR Apache-2.0).
// Design and threat notes: docs/adr/0021-vault-keys.md. The mesh wasm module does the cryptography;
// this file only moves bytes and records between the document and the wasm calls.

import { bytesToBase64, base64ToBytes, hexToBytes } from '../chat/dm.js';

export const MIN_PASSPHRASE_CHARS = 12;
const HEADER_AAD = new TextEncoder().encode('vault-header');
const DEVICE_KEY_AAD = new TextEncoder().encode('vault-key');
// A check value: the vault key sealed with a fixed plaintext. A device that receives a vault key from
// the document verifies it against this, so an entry written by a paired device cannot substitute a key.
const CHECK_AAD = new TextEncoder().encode('vault-check');
const CHECK_PLAIN = new TextEncoder().encode('tpt-family-hub vault check v1');
const HEADER = 'vaultHeader';
const DEVICES = 'vaultDevices';
const ITEMS = 'vaultItems';

/** The one message for any failure to unlock, so nothing reveals which part was wrong. */
export const UNLOCK_FAILED = 'That passphrase did not unlock the vault.';

/**
 * A rough strength hint for the passphrase meter. It is not a guarantee: there is no dictionary check.
 * @returns {{ score: 0|1|2|3|4, label: string, ok: boolean }}
 */
export function passphraseStrength(pass) {
  const text = String(pass ?? '');
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^a-zA-Z0-9]/].filter((re) => re.test(text)).length;
  let score = 0;
  if (text.length >= MIN_PASSPHRASE_CHARS) score += 1;
  if (text.length >= 16) score += 1;
  if (classes >= 2) score += 1;
  if (classes >= 3 && text.length >= 16) score += 1;
  const labels = ['Very weak', 'Weak', 'Fair', 'Good', 'Strong'];
  // Offline guessing is the attack here (the header is replicated to every device), so the bar is higher than a website's.
  return { score, label: labels[score], ok: text.length >= MIN_PASSPHRASE_CHARS && score >= 3 };
}

/** Wipe a key buffer. Best effort: the JavaScript engine may keep other copies. */
export function wipe(bytes) {
  if (bytes instanceof Uint8Array) bytes.fill(0);
}

/**
 * Create the vault for a family. Returns the vault key, which the caller keeps in memory only.
 * Refuses if a vault already exists, so two devices cannot overwrite each other's header.
 */
export function setupVault(doc, { mesh, passphrase }) {
  const strength = passphraseStrength(passphrase);
  if (!strength.ok) throw new Error(`Choose a passphrase of at least ${MIN_PASSPHRASE_CHARS} characters, and mix letters, numbers or symbols.`);
  if (doc.getMap(HEADER).has('current')) throw new Error('A vault already exists for this family.');

  const salt = mesh.vaultRandomSalt();
  const vk = mesh.vaultRandomKey();
  const kek = mesh.vaultDeriveKey(new TextEncoder().encode(passphrase), salt);
  const wrapped = mesh.vaultSeal(kek, HEADER_AAD, vk);
  wipe(kek);
  const check = mesh.vaultSeal(vk, CHECK_AAD, CHECK_PLAIN);
  doc.getMap(HEADER).set('current', { salt: bytesToBase64(salt), wrapped: bytesToBase64(wrapped), check: bytesToBase64(check), version: 1 });
  return vk;
}

/** Unlock with the passphrase. Returns the vault key, or throws UNLOCK_FAILED. */
export function unlockWithPassphrase(doc, { mesh, passphrase }) {
  const header = doc.getMap(HEADER).get('current');
  if (!header) throw new Error('There is no vault yet.');
  let kek;
  try {
    kek = mesh.vaultDeriveKey(new TextEncoder().encode(passphrase), base64ToBytes(header.salt));
    return mesh.vaultOpen(kek, HEADER_AAD, base64ToBytes(header.wrapped));
  } catch {
    throw new Error(UNLOCK_FAILED);
  } finally {
    wipe(kek);
  }
}

/**
 * Re-key: a device that holds the vault key sets a new passphrase. A new salt is used, and the vault
 * key is rewrapped. Entries are not re-encrypted, because the vault key does not change.
 */
export function changePassphrase(doc, { mesh, vk, newPassphrase }) {
  const strength = passphraseStrength(newPassphrase);
  if (!strength.ok) throw new Error(`Choose a passphrase of at least ${MIN_PASSPHRASE_CHARS} characters.`);
  const salt = mesh.vaultRandomSalt();
  const kek = mesh.vaultDeriveKey(new TextEncoder().encode(newPassphrase), salt);
  const wrapped = mesh.vaultSeal(kek, HEADER_AAD, vk);
  wipe(kek);
  const check = doc.getMap(HEADER).get('current')?.check ?? bytesToBase64(mesh.vaultSeal(vk, CHECK_AAD, CHECK_PLAIN));
  doc.getMap(HEADER).set('current', { salt: bytesToBase64(salt), wrapped: bytesToBase64(wrapped), check, version: 1 });
}

/**
 * Give a new device the vault key, sealed to its X25519 public key. The sender must hold the key.
 * @param {{ mesh: any, vk: Uint8Array, senderPrivate: Uint8Array, senderId: string, newDeviceId: string }} args
 */
export function admitDevice(doc, { mesh, vk, senderPrivate, senderId, newDeviceId }) {
  const sealed = mesh.dmSeal(senderPrivate, hexToBytes(newDeviceId), DEVICE_KEY_AAD, vk);
  doc.getMap(DEVICES).set(newDeviceId, { from: senderId, sealed: bytesToBase64(sealed) });
}

/**
 * Unlock on a device that was admitted: open its own copy of the vault key with its device key.
 * Returns null when this device has no copy. Used at cold start only; relocking needs the passphrase.
 */
export function unlockWithDeviceKey(doc, { mesh, privateKey, deviceId }) {
  const entry = doc.getMap(DEVICES).get(deviceId);
  const header = doc.getMap(HEADER).get('current');
  if (!entry || !header?.check) return null;
  try {
    const vk = mesh.dmOpen(privateKey, hexToBytes(entry.from), DEVICE_KEY_AAD, base64ToBytes(entry.sealed));
    // The key must match the header's check value. A substituted key fails here and is refused.
    mesh.vaultOpen(vk, CHECK_AAD, base64ToBytes(header.check));
    return vk;
  } catch {
    return null;
  }
}

/** Seal an entry under the vault key. `record` is a plain object; it is stored only as ciphertext. */
export function putEntry(doc, { mesh, vk, id, record }) {
  const plain = new TextEncoder().encode(JSON.stringify(record));
  const sealed = mesh.vaultSeal(vk, new TextEncoder().encode(id), plain);
  wipe(plain);
  doc.getMap(ITEMS).set(id, { sealed: bytesToBase64(sealed) });
}

export function deleteEntry(doc, id) {
  doc.getMap(ITEMS).delete(id);
}

/**
 * Every entry, decrypted in memory for display. An entry that will not open is reported as
 * `{ id, error }` rather than hidden, so damage is visible.
 */
export function listEntries(doc, { mesh, vk }) {
  const out = [];
  for (const [id, item] of doc.getMap(ITEMS).entries()) {
    try {
      const plain = mesh.vaultOpen(vk, new TextEncoder().encode(id), base64ToBytes(item.sealed));
      out.push({ id, ...JSON.parse(new TextDecoder().decode(plain)) });
      wipe(plain);
    } catch {
      out.push({ id, error: 'This entry could not be opened.' });
    }
  }
  return out.sort((a, b) => String(a.id).localeCompare(String(b.id)));
}

/** A simple auto-lock: forgets the vault key after `idleMs` without activity. */
export class VaultSession {
  // The timer functions are wrapped: browsers reject setTimeout when it is called as a method.
  constructor({ idleMs = 5 * 60 * 1000, setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (id) => clearTimeout(id), onLock = () => {} } = {}) {
    this.idleMs = idleMs;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.onLock = onLock;
    this.vk = null;
    this.timer = null;
  }

  get unlocked() {
    return this.vk !== null;
  }

  /** Keep the key. Call again on activity to restart the idle timer. */
  open(vk) {
    // Re-opening with the same key must not wipe it; a different key replaces the old one.
    if (this.vk && this.vk !== vk) this.lock();
    this.vk = vk;
    this.touch();
  }

  touch() {
    if (!this.vk) return;
    this.clearTimer(this.timer);
    this.timer = this.setTimer(() => this.lock(), this.idleMs);
  }

  lock() {
    this.clearTimer(this.timer);
    this.timer = null;
    if (this.vk) {
      wipe(this.vk);
      this.vk = null;
      this.onLock();
    }
  }
}
