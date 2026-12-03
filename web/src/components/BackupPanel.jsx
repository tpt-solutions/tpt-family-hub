// Settings: export a backup file, or restore one. Restore merges into the current data, never replaces it.
// The identity key is never exported (see lib/backup/backup.js). Design: docs/adr/0024-presence-backup-reliability.md.
import { useState } from 'preact/hooks';
import * as Y from 'yjs';
import { exportBackup, importBackup } from '../lib/backup/backup.js';
import { META_STORE } from '../lib/store/index.js';

/**
 * @param {{ doc: Y.Doc, db: { put: Function } }} props
 */
export function BackupPanel({ doc, db }) {
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

  async function onExport() {
    setError('');
    try {
      const text = await exportBackup({ doc, db });
      const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `tpt-family-hub-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setStatus('Backup saved. Keep it somewhere safe: it contains your family data, but the vault stays encrypted inside it.');
    } catch (err) {
      setError(err.message);
    }
  }

  async function onRestore(e) {
    const file = e.currentTarget.files?.[0];
    e.currentTarget.value = '';
    if (!file) return;
    setError('');
    try {
      const { update, meta } = importBackup(await file.text());
      Y.applyUpdate(doc, update, 'restore');
      for (const { key, value } of meta) {
        await db.put(META_STORE, value, key);
      }
      setStatus('Restored. Items from the backup were added to what this device already has. Nothing was removed.');
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <section class="backup" aria-label="Backup and restore">
      <h3>Backup</h3>
      <div class="row">
        <button type="button" onClick={onExport}>Export backup</button>
        <label>
          Restore from a backup file
          <input type="file" accept="application/json,.json" onChange={onRestore} />
        </label>
      </div>
      <p class="meta">
        A restored device still needs its own identity: the private key is not in backups, so this device keeps the key it already has.
      </p>
      {status && <p class="meta" role="status">{status}</p>}
      {error && <p class="error" role="alert">{error}</p>}
    </section>
  );
}
