// Location sharing for calendar events (TPT Solutions, MIT OR Apache-2.0). Decision: docs/adr/0028-location-share.md.
//
// Rules this module enforces:
//   - Opt-in per event (the event's `locationAsk` flag), and a consent prompt on each device, each time.
//   - Only during the event window: from 15 minutes before the start until the end.
//   - A share expires 2 hours after it was made, and is never written to the Yjs document or the hub.
//   - Sent only over direct P2P channels. Never relayed by tpt-cortex.

export const PROMPT_LEAD_MS = 15 * 60 * 1000;
export const SHARE_TTL_MS = 2 * 60 * 60 * 1000;
export const MAX_ACCURACY_M = 100000;

/** True when a device should ask whether to share location for this event now. */
export function inPromptWindow(event, now) {
  if (!event || !event.locationAsk) return false;
  return now >= event.start - PROMPT_LEAD_MS && now <= event.end;
}

/** The message a device sends to paired devices when the user agrees to share. */
export function makeLocationShare({ eventId, title, lat, lng, accuracy, by, now }) {
  return {
    type: 'location',
    eventId: String(eventId),
    title: String(title ?? '').slice(0, 200),
    lat,
    lng,
    accuracy: Math.round(accuracy),
    by: String(by ?? 'Family member').slice(0, 80),
    at: now,
    until: now + SHARE_TTL_MS,
  };
}

/**
 * Check a share received from a paired device. Returns a clean copy, or null if anything is out of range.
 * A share cannot claim to last longer than the rule allows.
 */
export function validLocationShare(msg, now) {
  if (!msg || msg.type !== 'location') return null;
  const { eventId, title, lat, lng, accuracy, by, at, until } = msg;
  if (typeof eventId !== 'string' || eventId.length === 0 || eventId.length > 64) return null;
  if (typeof title !== 'string' || title.length > 200) return null;
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) return null;
  if (!Number.isFinite(lng) || lng < -180 || lng > 180) return null;
  if (!Number.isFinite(accuracy) || accuracy < 0 || accuracy > MAX_ACCURACY_M) return null;
  if (typeof by !== 'string' || by.length > 80) return null;
  if (!Number.isFinite(at) || !Number.isFinite(until)) return null;
  if (until - at > SHARE_TTL_MS || until < at) return null;
  // Refuse a share from the future by more than a few minutes (clock skew), and any share already expired.
  if (at > now + 5 * 60 * 1000) return null;
  if (until <= now) return null;
  return { type: 'location', eventId, title, lat, lng, accuracy, by, at, until };
}

/** The live shares, newest first. Expired shares are dropped. */
export function liveShares(shares, now) {
  return shares.filter((s) => s.until > now).sort((a, b) => b.at - a.at);
}

/** A map link for a share. Opened only when someone taps it. Coordinates are formatted with a fixed precision. */
export function mapLink(lat, lng) {
  return `https://www.openstreetmap.org/?mlat=${lat.toFixed(5)}&mlon=${lng.toFixed(5)}#map=17/${lat.toFixed(5)}/${lng.toFixed(5)}`;
}
