# ADR 0028: Calendar location sharing

Status: Accepted. The owner asked for the recommended defaults; this is the recommendation, implemented.

## Context

The todo asks for "Pick up kids @ School" to prompt for a location share at the event's start, with the share
opt-in per event and an explicit consent prompt. Three questions were open: where a share goes, who can see
it, and how long it lives.

## Decision

- **Opt-in per event.** An event has a `locationAsk` flag, default off. The flag is stored with the event's
  revision in the Yjs document, like the other event fields.
- **A prompt on each device, each time.** From 15 minutes before the start until the end, a device whose
  calendar has such an event shows "Share my location with the family?". Nothing is read or sent without a tap.
  "Not now" dismisses it for this session only.
- **Direct only, never through the hub.** A share is sent over the P2P data channels (`PeerSync`), which are
  encrypted in transit by WebRTC. It is never sent through tpt-cortex, and never in Hub Mode. Hub Mode shows
  that location needs a paired device.
- **Not stored.** A share is held in memory on the receiving device. It is not written to the Yjs document,
  the IndexedDB store, the backup file, or the hub.
- **Expires.** A share lasts 2 hours from when it was made. Expired shares are dropped from the screen.
- **Checked on receipt.** Latitude, longitude, accuracy, text lengths, times and lifetime are all range-checked
  (`validLocationShare`). A share cannot claim to be from the future or to last longer than 2 hours.
- **Map link on tap only.** The share shows an OpenStreetMap link, which opens only when someone taps it.
  Opening it contacts that service from the tapping device, which is the only third-party request this feature makes.

## Consequences

- A family member who is not on a paired device never receives a share. That is the intended trade-off.
- A share is visible only while the receiving app is open. A device that was closed misses it. Nothing is
  kept for later, so nothing is left behind.
- `navigator.geolocation` is asked for only after the tap. The browser's own permission prompt still applies.

## Limits

- Not tested on devices or in a real browser with a real GPS. The rules are unit-tested (`location-share.test.js`).
- The panel is wired into the app but its UI has not been clicked through in a browser.
- A device that shares its location can still be seen by anyone who holds the device's paired channel. That
  is the family group, by design.
