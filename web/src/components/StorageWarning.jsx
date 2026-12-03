// Warning surface for storage problems: high usage, no persistence, eviction, or an unsupported browser.

const messages = {
  'quota-high': 'Storage is nearly full. Old photos may need to be removed.',
  'not-persistent':
    'The browser may delete this app’s data under storage pressure. Keep the app installed and open it regularly.',
  unsupported: 'This browser does not report storage use, so storage warnings are not available.',
  evicted: 'The browser removed some of this app’s saved data. Restore it from another family device or a backup.',
  'store-unavailable': 'Local storage could not be opened. Changes made now may not be kept.',
};

export function StorageWarning({ status }) {
  if (!status || status.warnings.length === 0) return null;
  const pct = status.ratio === null ? null : Math.round(status.ratio * 100);
  return (
    <aside class="warn" role="alert">
      <ul>
        {status.warnings.map((w) => (
          <li key={w}>{messages[w]}</li>
        ))}
      </ul>
      {pct !== null && <p class="meta">Using {pct}% of available storage.</p>}
    </aside>
  );
}
