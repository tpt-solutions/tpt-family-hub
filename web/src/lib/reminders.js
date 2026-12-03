// Reminders for calendar events (TPT Solutions, MIT OR Apache-2.0).
// P2P Mode: local notifications, scheduled with timers while the app is open (see docs/adr/0023).
// Hub Mode uses the server push path in lib/push/subscribe.js; both use the same reminder list.
import { eventsSnapshot } from './calendar/doc.js';
import { occurrencesBetween } from './calendar/model.js';

export const DEFAULT_LEAD_MS = 10 * 60 * 1000;
/** How far ahead reminders are computed and scheduled. Longer horizons need a re-check when the app opens. */
export const HORIZON_MS = 24 * 60 * 60 * 1000;

/** A tag for one occurrence. Safe as a push tag: only letters, digits, '-' and the start time. */
export function reminderTag(eventId, start) {
  return `ev-${String(eventId).replace(/[^A-Za-z0-9-]/g, '')}-${start}`;
}

/**
 * Reminders for occurrences that start after `now + leadMs` and within the horizon.
 * @param {import('yjs').Doc} doc
 * @returns {{ tag: string, eventId: string, title: string, start: number, fireAt: number }[]}
 */
export function dueReminders(doc, { now = Date.now(), leadMs = DEFAULT_LEAD_MS, horizonMs = HORIZON_MS } = {}) {
  const out = [];
  const from = now + leadMs;
  const to = now + horizonMs + leadMs;
  for (const event of eventsSnapshot(doc)) {
    for (const occ of occurrencesBetween(event, from, to)) {
      // occurrencesBetween returns anything overlapping the window; a reminder needs a start inside it.
      if (occ.start < from) continue;
      out.push({
        tag: reminderTag(event.id, occ.start),
        eventId: event.id,
        title: event.title,
        start: occ.start,
        fireAt: occ.start - leadMs,
      });
    }
  }
  return out.sort((a, b) => a.fireAt - b.fireAt);
}

/**
 * Schedule a notification for each reminder with a timer. Returns a function that cancels them all.
 * Timers do not run while the app is closed; that is a platform limit, not something code can change.
 */
export function scheduleLocalReminders(reminders, { notify, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const timers = reminders.map((r) => setTimer(() => notify(r), Math.max(0, r.fireAt - now())));
  return () => timers.forEach((t) => clearTimer(t));
}

/**
 * Show one reminder through the Notification API, if the user has granted permission.
 * @returns {'shown'|'not-permitted'|'unsupported'}
 */
export function showLocalNotification(reminder, { NotificationImpl = globalThis.Notification } = {}) {
  if (!NotificationImpl) return 'unsupported';
  if (NotificationImpl.permission !== 'granted') return 'not-permitted';
  new NotificationImpl('Coming up', { body: reminder.title, tag: reminder.tag });
  return 'shown';
}

/** Ask for notification permission. Must be called from a user gesture on iOS. */
export async function requestNotificationPermission({ NotificationImpl = globalThis.Notification } = {}) {
  if (!NotificationImpl) return 'unsupported';
  if (NotificationImpl.permission !== 'default') return NotificationImpl.permission;
  return NotificationImpl.requestPermission();
}
