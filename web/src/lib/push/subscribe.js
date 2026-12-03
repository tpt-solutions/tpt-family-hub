// Web Push subscription and reminder scheduling against tpt-cortex (TPT Solutions, MIT OR Apache-2.0).
// Protocol: docs/adr/0023-reminders-web-push.md. The daemon learns a device id, a push endpoint, the
// browser's public key and auth secret, and due times with opaque tags. It never receives event titles.
import { applicationServerKeyBytes } from './base64url.js';

/** The request body for /api/push/subscribe, from a PushSubscription's JSON form. */
export function subscriptionBody(deviceId, subscriptionJson) {
  const keys = subscriptionJson?.keys ?? {};
  if (!subscriptionJson?.endpoint || !keys.p256dh || !keys.auth) {
    throw new Error('the push subscription is missing its endpoint or keys');
  }
  return { deviceId, endpoint: subscriptionJson.endpoint, p256dh: keys.p256dh, auth: keys.auth };
}

/** HTTP base URL of the daemon, from its WebSocket URL (ws://host:port/ws -> http://host:port). */
export function httpBaseFromWs(wsUrl) {
  const url = new URL(wsUrl);
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
  url.pathname = '';
  url.search = '';
  return url.origin;
}

async function postJson(fetchImpl, url, body) {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`the hub answered ${response.status}`);
  return response;
}

/** Ask the hub for its VAPID public key. */
export async function fetchPublicKey(base, fetchImpl = globalThis.fetch) {
  const response = await fetchImpl(`${base}/api/push/public-key`);
  if (!response.ok) throw new Error(`the hub has no push key (${response.status})`);
  return (await response.json()).publicKey;
}

/**
 * Subscribe this browser for reminders and register it with the hub.
 * @param {{ registration: ServiceWorkerRegistration, base: string, deviceId: string, fetchImpl?: typeof fetch }} args
 */
export async function subscribeForReminders({ registration, base, deviceId, fetchImpl = globalThis.fetch }) {
  const publicKey = await fetchPublicKey(base, fetchImpl);
  const existing = await registration.pushManager.getSubscription();
  const subscription =
    existing ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: applicationServerKeyBytes(publicKey),
    }));
  await postJson(fetchImpl, `${base}/api/push/subscribe`, subscriptionBody(deviceId, subscription.toJSON()));
  return subscription;
}

/**
 * Ask the hub to send a generic notification at `at` (Unix seconds). Only the device id and the tag are sent.
 */
export async function scheduleRemoteReminder({ base, deviceId, at, tag, fetchImpl = globalThis.fetch }) {
  await postJson(fetchImpl, `${base}/api/push/schedule`, { deviceId, at: Math.floor(at), tag });
}
