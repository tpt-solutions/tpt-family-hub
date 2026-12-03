// The five micro-apps, in tab-bar order (TPT Solutions, MIT OR Apache-2.0).
// Phase 2 onwards replaces the placeholder views with the real apps.

/** @type {{ id: string, label: string, glyph: string, phase: number }[]} */
export const TABS = [
  { id: 'chat', label: 'Chat', glyph: '💬', phase: 2 },
  { id: 'lists', label: 'Lists', glyph: '🛒', phase: 3 },
  { id: 'calendar', label: 'Calendar', glyph: '📅', phase: 4 },
  { id: 'album', label: 'Album', glyph: '🖼️', phase: 5 },
  { id: 'vault', label: 'Vault', glyph: '🔒', phase: 6 },
];

/** Viewport width (px) at and above which the side drawer replaces the bottom bar. */
export const DRAWER_MIN_WIDTH = 900;

/**
 * @param {string} id
 * @returns {{ id: string, label: string, glyph: string, phase: number } | undefined}
 */
export function findTab(id) {
  return TABS.find((t) => t.id === id);
}
