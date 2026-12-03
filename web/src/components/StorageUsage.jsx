// Settings: what this device holds (photo count and size) and how much of the browser quota the app uses.
import { useEffect, useState } from 'preact/hooks';
import { getStorageStatus } from '../lib/db/quota.js';
import { photoBlobUsage, usageLines } from '../lib/db/usage.js';

/**
 * @param {{ db: { iterate: Function } | null }} props
 */
export function StorageUsage({ db }) {
  const [lines, setLines] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    if (!db) return undefined;
    Promise.all([getStorageStatus(), photoBlobUsage(db)])
      .then(([status, photos]) => {
        if (!cancelled) setLines(usageLines(status, photos));
      })
      .catch((err) => {
        if (!cancelled) setError(`Storage use could not be read: ${err.message}`);
      });
    return () => {
      cancelled = true;
    };
  }, [db]);

  return (
    <section class="storage-usage" aria-labelledby="storage-usage-title">
      <h2 id="storage-usage-title">Storage on this device</h2>
      {error && <p class="error" role="alert">{error}</p>}
      {!error && lines === null && <p class="meta">Reading storage use…</p>}
      {lines && (
        <ul>
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
