// Vault tab: set up or unlock the family vault, keep private entries, share the vault with a device.
// Design: docs/adr/0021-vault-keys.md. The vault key lives in memory only, and locks when idle.
import { useEffect, useRef, useState } from 'preact/hooks';
import { newMessageId } from '../lib/chat/model.js';
import { wifiPayload, qrSvg } from '../lib/vault/wifi-qr.js';
import { DocumentsPanel } from './DocumentsPanel.jsx';
import {
  MIN_PASSPHRASE_CHARS,
  passphraseStrength,
  setupVault,
  unlockWithPassphrase,
  unlockWithDeviceKey,
  changePassphrase,
  admitDevice,
  putEntry,
  listEntries,
  deleteEntry,
  VaultSession,
} from '../lib/vault/vault.js';

const IDLE_MS = 5 * 60 * 1000;
const TYPES = {
  wifi: { label: 'Wi-Fi', fields: ['network', 'password'] },
  emergency: { label: 'Emergency contact', fields: ['name', 'phone', 'notes'] },
  medical: { label: 'Medical', fields: ['name', 'bloodType', 'allergies', 'insurancePolicy'] },
  recipe: { label: 'Recipe', fields: ['name', 'ingredients', 'method'] },
};
const FIELD_LABELS = {
  network: 'Network name',
  password: 'Password',
  name: 'Name',
  phone: 'Phone',
  notes: 'Notes',
  bloodType: 'Blood type',
  allergies: 'Allergies',
  insurancePolicy: 'Insurance policy number',
  ingredients: 'Ingredients',
  method: 'Method',
};

/**
 * @param {{ doc: import('yjs').Doc, identity: { deviceId: string, privateKey: Uint8Array }, mesh: any }} props
 */
/**
 * @param {{ doc: any, identity: any, mesh: any, db?: any, hub?: any, arrivals?: number, onWantedIds?: (ids: string[]) => void }} props
 */
export function VaultView({ doc, identity, mesh, db = null, hub = null, arrivals = 0, onWantedIds = () => {} }) {
  const [, setTick] = useState(0);
  const [locked, setLocked] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pass, setPass] = useState('');
  const [confirm, setConfirm] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);
  const [entryType, setEntryType] = useState('wifi');
  const [entryFields, setEntryFields] = useState({});
  const [shareDevice, setShareDevice] = useState('');
  const [newPass, setNewPass] = useState('');
  const [qrFor, setQrFor] = useState(null);
  const sessionRef = useRef(null);

  const hasVault = Boolean(doc.getMap('vaultHeader').get('current'));

  if (!sessionRef.current) {
    sessionRef.current = new VaultSession({
      idleMs: IDLE_MS,
      onLock: () => setLocked(true),
    });
  }
  const session = sessionRef.current;

  useEffect(() => {
    const bump = () => setTick((n) => n + 1);
    doc.on('update', bump);
    return () => {
      doc.off('update', bump);
      session.lock();
    };
  }, [doc]);

  // Cold start: a device that was admitted opens with its device key, without the passphrase.
  useEffect(() => {
    if (!hasVault || session.unlocked) return;
    const vk = unlockWithDeviceKey(doc, { mesh, privateKey: identity.privateKey, deviceId: identity.deviceId });
    if (vk) {
      session.open(vk);
      setLocked(false);
    }
  }, [hasVault]);

  function run(fn) {
    setError('');
    setNotice('');
    try {
      fn();
    } catch (err) {
      setError(err.message);
    }
  }

  // Any interaction counts as activity, so the idle timer restarts.
  const activity = () => session.touch();

  function doSetup(e) {
    e.preventDefault();
    run(() => {
      if (pass !== confirm) throw new Error('The two passphrases do not match.');
      if (!acknowledged) throw new Error('Tick the box to confirm you understand there is no recovery.');
      const vk = setupVault(doc, { mesh, passphrase: pass });
      session.open(vk);
      setLocked(false);
      setPass('');
      setConfirm('');
    });
  }

  function doUnlock(e) {
    e.preventDefault();
    run(() => {
      const vk = unlockWithPassphrase(doc, { mesh, passphrase: pass });
      session.open(vk);
      setLocked(false);
      setPass('');
    });
  }

  function saveEntry(e) {
    e.preventDefault();
    activity();
    run(() => {
      const record = { type: entryType };
      for (const f of TYPES[entryType].fields) record[f] = String(entryFields[f] ?? '').trim();
      if (!record[TYPES[entryType].fields[0]]) throw new Error(`${FIELD_LABELS[TYPES[entryType].fields[0]]} is required.`);
      putEntry(doc, { mesh, vk: session.vk, id: newMessageId(), record });
      setEntryFields({});
      setNotice('Saved.');
    });
  }

  function share(e) {
    e.preventDefault();
    activity();
    run(() => {
      const id = shareDevice.trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(id)) throw new Error('A device key is 64 letters and numbers (0-9, a-f).');
      if (id === identity.deviceId) throw new Error('That is this device.');
      admitDevice(doc, { mesh, vk: session.vk, senderPrivate: identity.privateKey, senderId: identity.deviceId, newDeviceId: id });
      setShareDevice('');
      setNotice('Shared. That device can open the vault with its device key.');
    });
  }

  function doChangePassphrase(e) {
    e.preventDefault();
    activity();
    run(() => {
      if (!passphraseStrength(newPass).ok) throw new Error(`Choose a passphrase of at least ${MIN_PASSPHRASE_CHARS} characters.`);
      changePassphrase(doc, { mesh, vk: session.vk, newPassphrase: newPass });
      setNewPass('');
      setNotice(
        'Passphrase changed. The vault key itself did not change, so devices that already hold it keep access, and copies of the old passphrase header still exist in older sync data. This does not revoke anyone.',
      );
    });
  }

  if (!hasVault) {
    const strength = passphraseStrength(pass);
    return (
      <section class="vault" aria-label="Vault">
        <h2>Set up the family vault</h2>
        <p class="error" role="alert">
          There is no recovery. If the passphrase is lost, the vault cannot be opened, by anyone, including us.
        </p>
        <form class="event-form" onSubmit={doSetup}>
          <label for="v-pass">Family passphrase</label>
          <input id="v-pass" type="password" autocomplete="new-password" value={pass} onInput={(e) => setPass(e.currentTarget.value)} />
          <label for="v-confirm">Type it again</label>
          <input id="v-confirm" type="password" autocomplete="new-password" value={confirm} onInput={(e) => setConfirm(e.currentTarget.value)} />
          <p class="meta" role="status">Strength: {strength.label}. At least {MIN_PASSPHRASE_CHARS} characters, mixing letters, numbers or symbols.</p>
          <label class="row">
            <input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.currentTarget.checked)} />
            I understand there is no recovery.
          </label>
          <button type="submit" class="primary" disabled={!pass || !confirm}>Create vault</button>
        </form>
        {error && <p class="error" role="alert">{error}</p>}
      </section>
    );
  }

  if (locked) {
    return (
      <section class="vault" aria-label="Vault">
        <h2>Vault is locked</h2>
        <form class="event-form" onSubmit={doUnlock}>
          <label for="v-unlock">Family passphrase</label>
          <input id="v-unlock" type="password" autocomplete="current-password" value={pass} onInput={(e) => setPass(e.currentTarget.value)} />
          <button type="submit" class="primary" disabled={!pass}>Unlock</button>
        </form>
        {error && <p class="error" role="alert">{error}</p>}
      </section>
    );
  }

  const entries = listEntries(doc, { mesh, vk: session.vk });
  const fields = TYPES[entryType].fields;
  return (
    <section class="vault" aria-label="Vault" onPointerDown={activity} onKeyDown={activity}>
      <header class="chat-head">
        <h2>Vault</h2>
        <button type="button" class="ghost" onClick={() => session.lock()}>Lock now</button>
      </header>
      <p class="meta">Locks after 5 minutes without use. Entries are encrypted before they leave this device.</p>

      {error && <p class="error" role="alert">{error}</p>}
      {notice && <p class="meta" role="status">{notice}</p>}

      <ul class="list-items" aria-label="Vault entries">
        {entries.length === 0 && <li class="muted">No entries yet.</li>}
        {entries.filter((e) => e.kind !== 'document').map((e) =>
          e.error ? (
            <li key={e.id} class="error">{e.error}</li>
          ) : (
            <li key={e.id} class="list-item">
              <span class="item-text">
                <strong>{TYPES[e.type]?.label ?? 'Entry'}:</strong>{' '}
                {(TYPES[e.type]?.fields ?? []).filter((f) => e[f]).map((f) => `${FIELD_LABELS[f]} ${e[f]}`).join(' · ')}
                {qrFor === e.id && (
                  <img
                    class="wifi-qr"
                    alt={`Join code for ${e.network}`}
                    src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(qrSvg(wifiPayload({ network: e.network, password: e.password })))}`}
                  />
                )}
              </span>
              {e.type === 'wifi' && e.network && e.password && (
                <button type="button" class="ghost" aria-pressed={qrFor === e.id} onClick={() => setQrFor(qrFor === e.id ? null : e.id)}>
                  {qrFor === e.id ? 'Hide QR' : 'Show QR'}
                </button>
              )}
              <button type="button" class="ghost" onClick={() => run(() => deleteEntry(doc, e.id))}>Delete</button>
            </li>
          ),
        )}
      </ul>

      {db && (
        <DocumentsPanel
          doc={doc}
          mesh={mesh}
          vk={session.vk}
          entries={entries}
          db={db}
          hub={hub}
          identity={identity}
          arrivals={arrivals}
          onWantedIds={onWantedIds}
        />
      )}

      <form class="event-form" onSubmit={saveEntry} aria-label="Add a vault entry">
        <label for="v-type">Type</label>
        <select id="v-type" value={entryType} onChange={(e) => { setEntryType(e.currentTarget.value); setEntryFields({}); }}>
          {Object.entries(TYPES).map(([key, t]) => (
            <option key={key} value={key}>{t.label}</option>
          ))}
        </select>
        {fields.map((f) => (
          <div key={f} class="field-pair">
            <label for={`v-${f}`}>{FIELD_LABELS[f]}</label>
            <input
              id={`v-${f}`}
              type={f === 'password' ? 'password' : 'text'}
              autocomplete="off"
              value={entryFields[f] ?? ''}
              onInput={(e) => setEntryFields({ ...entryFields, [f]: e.currentTarget.value })}
            />
          </div>
        ))}
        <div class="row">
          <button type="submit" class="primary">Save entry</button>
        </div>
      </form>

      <form class="event-form" onSubmit={share} aria-label="Share the vault with a device">
        <label for="v-device">Share with a device (its device key)</label>
        <input id="v-device" value={shareDevice} onInput={(e) => setShareDevice(e.currentTarget.value)} autocomplete="off" />
        <div class="row">
          <button type="submit">Share vault</button>
        </div>
      </form>

      <form class="event-form" onSubmit={doChangePassphrase} aria-label="Change the passphrase">
        <label for="v-newpass">New passphrase</label>
        <input id="v-newpass" type="password" autocomplete="new-password" value={newPass} onInput={(e) => setNewPass(e.currentTarget.value)} />
        <div class="row">
          <button type="submit">Change passphrase</button>
        </div>
      </form>
    </section>
  );
}
