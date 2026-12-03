import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import * as Y from 'yjs';
import * as mesh from 'tpt-family-mesh-core';
import { bytesToHex, bytesToBase64, base64ToBytes } from '../src/lib/chat/dm.js';
import {
  setupVault,
  unlockWithPassphrase,
  changePassphrase,
  admitDevice,
  unlockWithDeviceKey,
  putEntry,
  listEntries,
  deleteEntry,
  passphraseStrength,
  VaultSession,
  UNLOCK_FAILED,
} from '../src/lib/vault/vault.js';

const here = dirname(fileURLToPath(import.meta.url));
const wasmBytes = readFileSync(join(here, '..', 'node_modules', 'tpt-family-mesh-core', 'tpt_family_mesh_bg.wasm'));
mesh.initSync({ module: wasmBytes });

const PASS = 'orange lamp river 2026';
const NEW_PASS = 'blue kettle mountain 2027';

function device() {
  const kp = mesh.generateKeypair();
  return {
    privateKey: new Uint8Array(kp.private),
    publicKey: new Uint8Array(kp.public),
    id: bytesToHex(new Uint8Array(kp.public)),
  };
}

function encodedDoc(doc) {
  return Buffer.from(Y.encodeStateAsUpdate(doc));
}

test('passphrase strength needs length and some variety', () => {
  assert.equal(passphraseStrength('short').ok, false);
  assert.equal(passphraseStrength('abcdefghijkl').ok, false, 'twelve lowercase letters is only one character class');
  assert.equal(passphraseStrength(PASS).ok, true);
  assert.equal(passphraseStrength('password1234').ok, false, 'twelve characters with two classes is not enough');
});

test('setting up a vault, then unlocking with the passphrase, gives back the same key', () => {
  const doc = new Y.Doc();
  const vk = setupVault(doc, { mesh, passphrase: PASS });
  const again = unlockWithPassphrase(doc, { mesh, passphrase: PASS });
  assert.deepEqual(Array.from(again), Array.from(vk));
});

test('a second setup is refused, so one device cannot overwrite the family header', () => {
  const doc = new Y.Doc();
  setupVault(doc, { mesh, passphrase: PASS });
  assert.throws(() => setupVault(doc, { mesh, passphrase: NEW_PASS }), /already exists/);
});

test('a weak passphrase is refused at setup', () => {
  assert.throws(() => setupVault(new Y.Doc(), { mesh, passphrase: 'password' }), /at least 12/);
});

test('a wrong passphrase and a damaged header give the same message', () => {
  const doc = new Y.Doc();
  setupVault(doc, { mesh, passphrase: PASS });
  let wrongMessage;
  try {
    unlockWithPassphrase(doc, { mesh, passphrase: 'orange lamp river 2025' });
  } catch (err) {
    wrongMessage = err.message;
  }
  assert.equal(wrongMessage, UNLOCK_FAILED);

  const header = doc.getMap('vaultHeader').get('current');
  const wrapped = base64ToBytes(header.wrapped);
  wrapped[wrapped.length - 1] ^= 1;
  doc.getMap('vaultHeader').set('current', { ...header, wrapped: bytesToBase64(wrapped) });
  assert.throws(() => unlockWithPassphrase(doc, { mesh, passphrase: PASS }), (err) => err.message === UNLOCK_FAILED);
});

test('an admitted device opens its copy of the key; a device not admitted gets nothing', () => {
  const doc = new Y.Doc();
  const vk = setupVault(doc, { mesh, passphrase: PASS });
  const mum = device();
  const tablet = device();
  const stranger = device();
  admitDevice(doc, { mesh, vk, senderPrivate: mum.privateKey, senderId: mum.id, newDeviceId: tablet.id });

  const got = unlockWithDeviceKey(doc, { mesh, privateKey: tablet.privateKey, deviceId: tablet.id });
  assert.deepEqual(Array.from(got), Array.from(vk));
  assert.equal(unlockWithDeviceKey(doc, { mesh, privateKey: stranger.privateKey, deviceId: stranger.id }), null);
});

test('entries round trip, and show up in the list with their type', () => {
  const doc = new Y.Doc();
  const vk = setupVault(doc, { mesh, passphrase: PASS });
  putEntry(doc, { mesh, vk, id: 'wifi:home', record: { type: 'wifi', network: 'Home', password: 'sunflower-41' } });
  putEntry(doc, { mesh, vk, id: 'emergency:gran', record: { type: 'emergency', name: 'Gran', phone: '021 555 0100' } });
  const entries = listEntries(doc, { mesh, vk });
  assert.equal(entries.length, 2);
  assert.equal(entries.find((e) => e.id === 'wifi:home').password, 'sunflower-41');
  assert.equal(entries.find((e) => e.id === 'emergency:gran').type, 'emergency');
});

test('an entry cannot be opened under another id, and a wrong key shows the entry as unreadable', () => {
  const doc = new Y.Doc();
  const vk = setupVault(doc, { mesh, passphrase: PASS });
  putEntry(doc, { mesh, vk, id: 'medical:sam', record: { type: 'medical', allergies: 'peanuts' } });
  const item = doc.getMap('vaultItems').get('medical:sam');
  doc.getMap('vaultItems').set('medical:other', item);
  const moved = listEntries(doc, { mesh, vk }).find((e) => e.id === 'medical:other');
  assert.ok(moved.error, 'moved entry is reported, not shown');

  const wrongKey = mesh.vaultRandomKey();
  assert.ok(listEntries(doc, { mesh, vk: wrongKey }).every((e) => e.error));
});

test('the synced document holds no plaintext: no entry text, no passphrase', () => {
  const doc = new Y.Doc();
  const vk = setupVault(doc, { mesh, passphrase: PASS });
  // Ids are random, as the app makes them. A descriptive id would show the entry type in plaintext.
  putEntry(doc, { mesh, vk, id: 'c0ffee12-7a5b-4d1e-9f00-1a2b3c4d5e6f', record: { type: 'wifi', password: 'sunflower-41' } });
  putEntry(doc, { mesh, vk, id: '5e1f0a9b-2c3d-4e5f-8a6b-7c8d9e0f1a2b', record: { type: 'medical', allergies: 'peanuts' } });
  const bytes = encodedDoc(doc).toString('latin1');
  for (const secret of ['sunflower-41', 'peanuts', 'wifi', 'medical', PASS]) {
    assert.equal(bytes.includes(secret), false, `"${secret}" appears in the synced bytes`);
  }
});

test('changing the passphrase keeps the entries and retires the old passphrase', () => {
  const doc = new Y.Doc();
  const vk = setupVault(doc, { mesh, passphrase: PASS });
  putEntry(doc, { mesh, vk, id: 'wifi:home', record: { password: 'sunflower-41' } });

  const unlocked = unlockWithPassphrase(doc, { mesh, passphrase: PASS });
  changePassphrase(doc, { mesh, vk: unlocked, newPassphrase: NEW_PASS });

  assert.throws(() => unlockWithPassphrase(doc, { mesh, passphrase: PASS }), (err) => err.message === UNLOCK_FAILED);
  const again = unlockWithPassphrase(doc, { mesh, passphrase: NEW_PASS });
  assert.equal(listEntries(doc, { mesh, vk: again })[0].password, 'sunflower-41');
});

test('an entry can be deleted', () => {
  const doc = new Y.Doc();
  const vk = setupVault(doc, { mesh, passphrase: PASS });
  putEntry(doc, { mesh, vk, id: 'wifi:home', record: { password: 'x' } });
  deleteEntry(doc, 'wifi:home');
  assert.deepEqual(listEntries(doc, { mesh, vk }), []);
});

test('the vault session forgets the key after the idle time, and says so', () => {
  let scheduled = null;
  let cleared = 0;
  let locked = 0;
  const session = new VaultSession({
    idleMs: 1000,
    setTimer: (fn) => {
      scheduled = fn;
      return 'timer';
    },
    clearTimer: () => {
      cleared += 1;
    },
    onLock: () => {
      locked += 1;
    },
  });
  const vk = new Uint8Array(32).fill(9);
  session.open(vk);
  assert.equal(session.unlocked, true);
  session.touch();
  assert.ok(cleared >= 1, 'activity restarts the timer');
  scheduled();
  assert.equal(session.unlocked, false);
  assert.equal(locked, 1);
  assert.ok(vk.every((b) => b === 0), 'the key bytes are overwritten');
});

test('a vault key substituted through the device list is refused at cold start', () => {
  const doc = new Y.Doc();
  setupVault(doc, { mesh, passphrase: PASS });
  const victim = device();
  // An attacker who can write the document picks their own key and seals it to the victim.
  const attacker = device();
  const forgedVk = mesh.vaultRandomKey();
  const sealed = mesh.dmSeal(attacker.privateKey, victim.publicKey, new TextEncoder().encode('vault-key'), forgedVk);
  doc.getMap('vaultDevices').set(victim.id, { from: attacker.id, sealed: bytesToBase64(sealed) });
  assert.equal(unlockWithDeviceKey(doc, { mesh, privateKey: victim.privateKey, deviceId: victim.id }), null);
});
