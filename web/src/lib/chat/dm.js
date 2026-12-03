// Direct-message encryption on top of the mesh WebAssembly module (TPT Solutions, MIT OR Apache-2.0).
// See docs/adr/0017-dm-encryption.md. Plaintext never goes into the Yjs document.

import { dmKey } from './model.js';

export function bytesToBase64(bytes) {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

export function base64ToBytes(text) {
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function hexToBytes(hex) {
  if (!/^[0-9a-f]*$/i.test(hex) || hex.length % 2 !== 0) throw new Error('not a hex string');
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  return out;
}

export function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The associated data for one DM message. It binds the ciphertext to its room, its author and its id,
 * so a ciphertext copied into another message, or re-attributed to another author, does not open (ADR 0017).
 */
export function messageAad(room, author, id) {
  return `${room}|${author}|${id}`;
}

/**
 * Seal a DM body. `aad` comes from messageAad.
 * @param {{ mesh: any, privateKey: Uint8Array, theirKeyHex: string, aad: string, text: string }} args
 * @returns {string} base64 of the sealed bytes, stored as the message body
 */
export function sealDm({ mesh, privateKey, theirKeyHex, aad, text }) {
  const sealed = mesh.dmSeal(privateKey, hexToBytes(theirKeyHex), new TextEncoder().encode(aad), new TextEncoder().encode(text));
  return bytesToBase64(sealed);
}

/**
 * Open a DM body. Returns the text, or null if this device cannot open it (not the
 * recipient, or the message was altered).
 */
export function openDm({ mesh, privateKey, theirKeyHex, aad, body }) {
  try {
    const plain = mesh.dmOpen(privateKey, hexToBytes(theirKeyHex), new TextEncoder().encode(aad), base64ToBytes(body));
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}
