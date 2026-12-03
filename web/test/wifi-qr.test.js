import { test } from 'node:test';
import assert from 'node:assert/strict';
import { escapeWifiField, wifiPayload, qrSvg } from '../src/lib/vault/wifi-qr.js';

test('special characters in the network name and password are escaped', () => {
  assert.equal(escapeWifiField('a;b:c,d"e\\f'), 'a\\;b\\:c\\,d\\"e\\\\f');
  assert.equal(
    wifiPayload({ network: 'Home; Net', password: 'p:w,d' }),
    'WIFI:T:WPA;S:Home\\; Net;P:p\\:w\\,d;;',
  );
});

test('an open network has no password field', () => {
  assert.equal(wifiPayload({ network: 'Guest', security: 'nopass' }), 'WIFI:T:nopass;S:Guest;;');
});

test('missing network name or password is refused', () => {
  assert.throws(() => wifiPayload({ network: ' ', password: 'x' }), /network name/);
  assert.throws(() => wifiPayload({ network: 'Home', password: '' }), /password/);
});

test('the QR code is an SVG with cells', () => {
  const svg = qrSvg(wifiPayload({ network: 'Home', password: 'sunflower-41' }));
  assert.match(svg, /^<svg/);
  assert.match(svg, /<path/);
});
