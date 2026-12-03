# ADR 0023: Reminders through Web Push (Hub Mode) and local notifications (P2P Mode)

Status: Accepted for the protocol and the code. **Delivery to real push services is not yet verified,
and https push delivery is not built.** See "Not built" below.

## Context

Calendar events need reminders before they start. Two modes exist. In Hub Mode the daemon can
send a push notification, even when the phone's app is closed. In P2P Mode there is no server, so
reminders are local notifications, which only run while the app is open.

The daemon must not learn what the family's events are. A reminder should reveal nothing about the
event beyond the time and an opaque tag.

## Decision

### Hub Mode: Web Push

- The browser subscribes with `pushManager.subscribe`, using the daemon's VAPID public key as
  `applicationServerKey`. It posts its endpoint and keys to `POST /api/push/subscribe`.
- The client schedules a reminder with `POST /api/push/schedule` containing `deviceId`, `at` (Unix
  seconds) and `tag`. The tag is built from the event id and occurrence start. Titles are never sent.
  Any other field in the body is ignored, and a test checks that a title in the body is not echoed.
- The daemon's scheduler runs every 30 seconds. It sends each due reminder as RFC 8291 `aes128gcm`
  encrypted content, with a VAPID `Authorization` header (RFC 8292, ES256 JWT, valid 12 hours).
  The payload is fixed text: "You have something coming up", plus the tag.
- On success the reminder is deleted. A 404 or 410 from the push service removes that device's
  subscription and reminders, since the browser unsubscribed. Other failures are retried, and the
  reminder is dropped after 3 attempts.
- Limits: 200 pending reminders per device; 30 push requests per minute per client address, in
  memory; request bodies capped at 4 KiB; reminders at most 31 days ahead.
- Keys: `tpt-cortex vapid-generate` prints `TPT_VAPID_PRIVATE` and `TPT_VAPID_PUBLIC`, base64url.
  Set `TPT_VAPID_PRIVATE` in the add-on options or environment. `TPT_VAPID_SUBJECT` (a `mailto:` or
  `https:` URL) is optional. Without the private key, all push routes answer 503. The public key is
  not secret, and `GET /api/push/public-key` returns it.
- Storage: two tables in the queue's SQLite database, `push_subscriptions` and `push_reminders`.

### Cryptography

RustCrypto only. Each crate is MIT OR Apache-2.0, resolved to MIT, as in ADR 0007 and ADR 0017:
`p256` 0.14 (ECDH and ECDSA), `aes-gcm` 0.11, `hkdf` 0.12 (matches the existing `sha2` 0.10 and
`hmac` 0.12), `base64` 0.22. `cargo deny check` passes. The duplicate-version warnings are not failures.

The RFC 8291 encryption is checked against the RFC's Appendix A vector byte for byte
(`push::tests::rfc8291_appendix_a_vector_is_reproduced_exactly`). The integration test
`cortex/tests/push.test.mjs` decrypts a delivered message with Node's own crypto and verifies the
VAPID signature with the public key, so the two implementations agree.

### P2P Mode: local notifications

`web/src/lib/reminders.js` computes reminders from the calendar (`dueReminders`): one per
occurrence starting within the next day, ten minutes before it. It schedules them with timers
while the app is open and shows them with the Notification API when permission is granted.
Titles appear in these local notifications only; they never leave the device.

**Platform limits (not verified on devices):**
- Timers stop when the app is closed or suspended. Nothing fires in the background.
- iOS Safari: notifications need the app installed to the home screen and iOS 16.4 or later.
  Permission must be requested from a user gesture (`requestNotificationPermission`).
- Android Chrome: notifications work when the PWA is installed. Background delivery is not guaranteed.
- Desktop browsers: work while a tab is open.

### The event queue

Hub Mode's offline delivery of calendar edits already works. The tpt-cortex signal queue holds
Yjs updates for devices that are offline, as ADR 0012 describes, and the calendar uses the same
transport. No calendar-specific queue was added. The integration test covers the generic queue
with a list item (`cortex/tests/chat-sync.test.mjs`).

## Not built

- **https delivery.** Real push services (FCM, Mozilla, Apple) are https. This build has no TLS
  client: a TLS stack that is MIT-compatible and passes the licence policy is still to be chosen.
  Until then, `deliver_http` delivers only to `http://` endpoints, and an `https://` endpoint is
  reported as `TlsUnavailable`. After three attempts, reminders to https subscriptions are dropped.
  This is the main gap in Hub reminders.
- **Service worker handler.** `web/public/sw.js` needs a `push` listener and a `notificationclick`
  listener. The required code is below. It is not in the repository yet.
- **Device verification.** Nothing here has been run against a real push service or a phone.

Service worker code to add to `web/public/sw.js`:

```js
self.addEventListener('push', (event) => {
  let data = { title: 'tpt-family-hub', body: 'You have something coming up' };
  try { data = { ...data, ...event.data.json() }; } catch { /* keep the generic text */ }
  event.waitUntil(self.registration.showNotification(data.title, { body: data.body, tag: data.tag }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow('./'));
});
```

## Consequences

- The daemon sees device ids, push endpoints, browser keys, due times and tags. It does not see
  titles, locations or event bodies. A tag such as `ev-<uuid>-<start>` reveals the event's start
  time to the daemon, which the ADR accepts: the time is what the device asked to be reminded about.
- Push endpoints are sent to the push service by the daemon, so the service learns that the family
  receives reminders. That is inherent to Web Push.
- Rate limiting is per client address. On a shared network, one family member's requests count
  against the others'.
- Dependency policy note, to copy into `docs/dependency-policy.md`: `p256`, `aes-gcm`, `hkdf` and
  `base64` (MIT OR Apache-2.0, resolved to MIT) were added to `cortex` for Web Push.
