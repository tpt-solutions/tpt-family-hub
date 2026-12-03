// Calendar model: colours, recurrence, and day ranges (TPT Solutions, MIT OR Apache-2.0).
// Pure functions. Schema and conflict rules: docs/adr/0020-calendar-schema.md.

export const DAY_MS = 24 * 60 * 60 * 1000;
export const WEEK_MS = 7 * DAY_MS;
export const RECURRENCE = ['none', 'daily', 'weekly'];

/**
 * Colours for family members. Each passes WCAG 2.1 AA contrast (4.5:1) with white text, which is
 * checked by a test, so the event labels stay readable.
 */
export const MEMBER_PALETTE = ['#1f5fa8', '#8a3b8f', '#a14a00', '#2d6a2d', '#9b2226', '#3d4f8c', '#5c4b00', '#0e6b6b'];

function channel(c) {
  const v = c / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

/** Relative luminance of a #rrggbb colour (WCAG definition). */
export function luminance(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = channel((n >> 16) & 255);
  const g = channel((n >> 8) & 255);
  const b = channel(n & 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Contrast ratio between two colours, from 1 to 21. */
export function contrastRatio(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** A stable colour for a family member's name, from the palette. */
export function colourFor(name) {
  let hash = 0;
  for (const ch of String(name)) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  return MEMBER_PALETTE[hash % MEMBER_PALETTE.length];
}

/** Start of the local calendar day containing `ms`. */
export function startOfDay(ms) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** The local calendar day as YYYY-MM-DD, for form inputs and grouping. */
export function dayKey(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Occurrences of an event that start within [from, to).
 * Returns { start, end } pairs. Weekly and daily steps are 7 and 1 days of 24 hours, so an
 * event that spans a daylight-saving change may start an hour off after the change; see the ADR.
 */
export function occurrencesBetween(event, from, to) {
  const duration = event.end - event.start;
  const step = event.recurrence === 'weekly' ? WEEK_MS : event.recurrence === 'daily' ? DAY_MS : null;
  if (!step) {
    return event.start < to && event.end > from ? [{ start: event.start, end: event.end }] : [];
  }
  const out = [];
  // First occurrence not ending before `from`.
  let n = Math.max(0, Math.floor((from - duration - event.start) / step));
  for (let start = event.start + n * step; start < to; start += step) {
    if (start + duration > from) out.push({ start, end: start + duration });
  }
  return out;
}

/** Parse a local date (YYYY-MM-DD) and time (HH:MM) into epoch milliseconds, or null if either is malformed. */
/**
 * Turn chat text into a calendar event when it names a time on the day it was sent, such as
 * "Pick up kids at 3pm". Returns { title, start, end } (one hour long), or null.
 * Times need am/pm, or a 24-hour hour from 13 to 23, so "at 3" is never guessed.
 * @param {string} text
 * @param {number} sentAt  Time the message was sent (ms). Its local date is used.
 */
export function eventFromPhrase(text, sentAt) {
  const match = /^\s*(.{2,80}?)\s+(?:at|@)\s*(\d{1,2})(?::([0-5]\d))?\s*(am|pm)?\s*[.!]?\s*$/i.exec(String(text ?? ''));
  if (!match) return null;
  const title = match[1].trim();
  let hour = Number(match[2]);
  const minute = match[3] ?? '00';
  const meridiem = match[4]?.toLowerCase();
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    if (meridiem === 'pm' && hour !== 12) hour += 12;
    if (meridiem === 'am' && hour === 12) hour = 0;
  } else if (hour < 13 || hour > 23) {
    return null;
  }
  const sent = new Date(sentAt);
  const start = new Date(sent.getFullYear(), sent.getMonth(), sent.getDate(), hour, Number(minute)).getTime();
  if (!title || Number.isNaN(start)) return null;
  return { title, start, end: start + 60 * 60 * 1000 };
}

export function localInstant(date, time) {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date ?? '');
  const t = /^(\d{2}):(\d{2})$/.exec(time ?? '');
  if (!d || !t) return null;
  const ms = new Date(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2])).getTime();
  return Number.isNaN(ms) ? null : ms;
}
