// Per-device storage breakdown: what this device holds, and how much of the browser's quota it uses (TPT Solutions, MIT OR Apache-2.0).
// Photo bytes are the only large store (docs/adr/0022-album-storage.md), so they are counted on their own.

import { BLOB_STORE } from '../album/storage.js';

/**
 * Count and size the photo Blobs kept on this device.
 * @param {{ iterate: Function }} db  The app's database wrapper.
 * @returns {Promise<{ count: number, bytes: number }>}
 */
export async function photoBlobUsage(db) {
  let count = 0;
  let bytes = 0;
  await db.iterate(BLOB_STORE, (value) => {
    count += 1;
    bytes += Number(value?.size ?? 0);
  });
  return { count, bytes };
}

/** A byte count for people: "512 B", "18.4 KB", "3.2 MB", "1.1 GB". */
export function formatBytes(n) {
  if (!Number.isFinite(n) || n < 0) return 'unknown';
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = n / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/**
 * The lines the storage view shows. Pure, so the wording and the numbers can be tested.
 * @param {{ usage: number|null, quota: number|null, ratio: number|null, persisted: boolean|null, supported: boolean }} status
 * @param {{ count: number, bytes: number }} photos
 */
export function usageLines(status, photos) {
  const lines = [];
  lines.push(`Photos on this device: ${photos.count} (${formatBytes(photos.bytes)}).`);
  if (!status.supported || status.usage === null) {
    lines.push('This browser does not report total storage use.');
  } else if (status.quota) {
    const pct = status.ratio === null ? '' : ` (${Math.round(status.ratio * 100)}%)`;
    lines.push(`App data in total: ${formatBytes(status.usage)} of ${formatBytes(status.quota)} available${pct}.`);
  } else {
    lines.push(`App data in total: ${formatBytes(status.usage)}.`);
  }
  if (status.persisted === true) lines.push('The browser keeps this data unless you clear it.');
  else if (status.persisted === false) lines.push('The browser may delete this data under storage pressure.');
  return lines;
}
