// Keeps reminders scheduled while the app runs (TPT Solutions, MIT OR Apache-2.0).
// Local timers always run while the app is open. In Hub Mode, once this device has allowed push,
// each reminder's fire time and tag are also sent to the hub, so a notification arrives while the
// app is closed. The hub never receives event titles. Design: docs/adr/0023-reminders-web-push.md.
import { dueReminders, scheduleLocalReminders, showLocalNotification } from './reminders.js';
import { scheduleRemoteReminder, httpBaseFromWs } from './push/subscribe.js';

export const PUSH_FLAG_KEY = 'tpt.pushEnabled';
export const RECHECK_MS = 5 * 60 * 1000;
const DEBOUNCE_MS = 1000;

/**
 * Start keeping reminders scheduled. Returns a function that stops everything.
 * @param {{
 *   doc: import('yjs').Doc,
 *   deviceId: string,
 *   mode: 'hub'|'p2p',
 *   endpoint?: string | null,
 *   storage?: Storage | null,
 *   NotificationImpl?: typeof Notification,
 *   fetchImpl?: typeof fetch,
 *   now?: () => number,
 *   recheckMs?: number,
 * }} options
 */
export function startReminders({
  doc,
  deviceId,
  mode,
  endpoint = null,
  storage = globalThis.localStorage,
  NotificationImpl = globalThis.Notification,
  fetchImpl = globalThis.fetch,
  now = Date.now,
  recheckMs = RECHECK_MS,
}) {
  const pushAllowed =
    mode === 'hub' && Boolean(endpoint) && storage?.getItem(PUSH_FLAG_KEY) === '1' && NotificationImpl?.permission === 'granted';
  const base = pushAllowed ? httpBaseFromWs(endpoint) : null;
  const sentToHub = new Set();
  let cancelLocal = () => {};
  let stopped = false;
  let debounce = null;

  async function refresh() {
    if (stopped) return;
    const due = dueReminders(doc, { now: now() });
    cancelLocal();
    cancelLocal = scheduleLocalReminders(due, {
      notify: (r) => showLocalNotification(r, { NotificationImpl }),
      now,
    });
    if (!base) return;
    for (const r of due) {
      if (stopped || sentToHub.has(r.tag)) continue;
      sentToHub.add(r.tag);
      try {
        await scheduleRemoteReminder({ base, deviceId, at: r.fireAt / 1000, tag: r.tag, fetchImpl });
      } catch (err) {
        // Try again on the next refresh.
        sentToHub.delete(r.tag);
        console.warn('Could not schedule a reminder with the hub', err);
      }
    }
  }

  const onUpdate = () => {
    clearTimeout(debounce);
    debounce = setTimeout(refresh, DEBOUNCE_MS);
  };
  doc.on('update', onUpdate);
  const timer = setInterval(refresh, recheckMs);
  refresh();

  return () => {
    stopped = true;
    clearInterval(timer);
    clearTimeout(debounce);
    doc.off('update', onUpdate);
    cancelLocal();
  };
}
