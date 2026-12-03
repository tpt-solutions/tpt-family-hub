// Settings: allow reminder notifications on this device, and register for hub push in Hub Mode.
// Must be started from a click: iOS only asks for notification permission from a user gesture.
import { useState } from 'preact/hooks';
import { requestNotificationPermission } from '../lib/reminders.js';
import { subscribeForReminders, httpBaseFromWs } from '../lib/push/subscribe.js';
import { PUSH_FLAG_KEY } from '../lib/reminder-runner.js';

/**
 * @param {{ mode: 'hub'|'p2p', endpoint: string|null, deviceId: string }} props
 */
export function ReminderSettings({ mode, endpoint, deviceId }) {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function onAllow() {
    setBusy(true);
    setMessage('');
    try {
      const permission = await requestNotificationPermission();
      if (permission === 'unsupported') {
        setMessage('This browser does not support notifications.');
        return;
      }
      if (permission !== 'granted') {
        setMessage('Notifications are not allowed for this app. Allow them in the browser settings to get reminders.');
        return;
      }
      if (mode === 'hub' && endpoint) {
        const registration = await navigator.serviceWorker.ready;
        await subscribeForReminders({ registration, base: httpBaseFromWs(endpoint), deviceId });
        localStorage.setItem(PUSH_FLAG_KEY, '1');
        setMessage('Reminders will reach this device through the hub, even when the app is closed.');
      } else {
        setMessage('Reminders show while the app is open. Connect to the hub to get them when the app is closed.');
      }
    } catch (err) {
      setMessage(`Could not turn on reminders: ${err.message}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section class="reminders" aria-label="Reminders">
      <h3>Reminders</h3>
      <p class="meta">A reminder comes 10 minutes before each calendar event.</p>
      <button type="button" onClick={onAllow} disabled={busy}>Allow reminders on this device</button>
      {message && <p class="meta" role="status">{message}</p>}
    </section>
  );
}
