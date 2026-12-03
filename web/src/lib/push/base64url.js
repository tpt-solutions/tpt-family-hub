// base64url helpers for Web Push keys (TPT Solutions, MIT OR Apache-2.0). See docs/adr/0023-reminders-web-push.md.

/** Bytes to unpadded base64url text. */
export function toBase64Url(bytes) {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Unpadded or padded base64url text to bytes. Throws on characters outside the alphabet. */
export function fromBase64Url(text) {
  if (!/^[A-Za-z0-9_-]*={0,2}$/.test(text)) throw new Error('not base64url');
  const padded = text.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(text.length / 4) * 4, '=');
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/** The `applicationServerKey` form that pushManager.subscribe expects: a Uint8Array of the public key. */
export function applicationServerKeyBytes(publicKeyText) {
  const bytes = fromBase64Url(publicKeyText);
  if (bytes.length !== 65 || bytes[0] !== 0x04) throw new Error('VAPID public key must be an uncompressed P-256 point');
  return bytes;
}
