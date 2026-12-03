// Guest Wi-Fi join codes, generated on this device (TPT Solutions, MIT OR Apache-2.0).
// The QR image is drawn on screen only. It is never stored, so it never reaches the document or the hub.
// The QR library is qrcode-generator 2.0.4 (MIT, pinned in web/package.json).

import qrcode from 'qrcode-generator';

/** Escape the characters that have meaning in the WIFI: payload: \ ; , : and ". */
export function escapeWifiField(value) {
  return String(value).replace(/([\\;,:"])/g, '\\$1');
}

/** The payload a phone camera reads to join a WPA or open network. */
export function wifiPayload({ network, password = '', security = 'WPA' }) {
  const name = String(network ?? '').trim();
  if (!name) throw new Error('A Wi-Fi entry needs a network name.');
  const type = security === 'nopass' ? 'nopass' : security;
  if (type !== 'nopass' && !password) throw new Error('A password-protected network needs its password.');
  const pass = type === 'nopass' ? '' : `P:${escapeWifiField(password)};`;
  return `WIFI:T:${type};S:${escapeWifiField(name)};${pass};`;
}

/**
 * An SVG QR code for `text`. Error correction M balances size and damage tolerance.
 * @returns {string} SVG markup
 */
export function qrSvg(text, { cellSize = 6, margin = 2 } = {}) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize, margin, scalable: true });
}
