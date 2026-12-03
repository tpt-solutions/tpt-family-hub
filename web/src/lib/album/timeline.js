// Lazy-loading helper for the timeline (TPT Solutions, MIT OR Apache-2.0).
// Pure: the caller passes the full ordered list (from timelineSnapshot) and a cursor.

/**
 * A page of `size` items after `cursor`. The cursor is the id of the last item already shown
 * (null for the first page). Returns the items and the next cursor, or null when the list is finished.
 * Items are assumed to be in timeline order (newest first, from timelineSnapshot).
 * @template T
 * @param {T[]} items
 * @param {string|null} cursor
 * @param {number} size
 * @param {(item: T) => string} idOf
 */
export function pageAfter(items, cursor, size, idOf = (i) => i.id) {
  if (!Number.isInteger(size) || size < 1) throw new Error('Page size must be a positive whole number.');
  let start = 0;
  if (cursor !== null && cursor !== undefined) {
    const at = items.findIndex((i) => idOf(i) === cursor);
    // An unknown cursor (for example, the photo was deleted) restarts from the top rather than hiding everything.
    start = at < 0 ? 0 : at + 1;
  }
  const page = items.slice(start, start + size);
  const end = start + page.length;
  return { items: page, next: end < items.length && page.length > 0 ? idOf(page[page.length - 1]) : null };
}
