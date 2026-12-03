// Calendar location prompts and live shares (TPT Solutions, MIT OR Apache-2.0). Rules: lib/location/share.js, docs/adr/0028-location-share.md.
import { useEffect, useState } from 'preact/hooks';
import { eventsSnapshot } from '../lib/calendar/doc.js';
import { inPromptWindow, makeLocationShare, liveShares, mapLink } from '../lib/location/share.js';

/**
 * @param {{
 *   doc: import('yjs').Doc,
 *   identity: { name: string },
 *   mode: 'hub'|'p2p',
 *   peerCount: number,
 *   shares: object[],
 *   onShared: (share: object) => void,
 *   sendToPeers: (msg: object) => number,
 * }} props
 */
export function LocationPanel({ doc, identity, mode, peerCount, shares, onShared, sendToPeers }) {
  const [now, setNow] = useState(() => Date.now());
  const [answered, setAnswered] = useState(() => new Set());
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  // Re-check the windows every 30 seconds, and whenever the calendar changes.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    const bump = () => setNow(Date.now());
    doc.on('update', bump);
    return () => {
      clearInterval(timer);
      doc.off('update', bump);
    };
  }, [doc]);

  const prompts = eventsSnapshot(doc).filter((e) => inPromptWindow(e, now) && !answered.has(e.id));
  const live = liveShares(shares, now);
  // Hub Mode relays through tpt-cortex, and location must not pass through the hub. So it needs a paired device.
  const canShare = mode === 'p2p' && peerCount > 0;

  function share(event) {
    setStatus('');
    if (!canShare) {
      setStatus('Location is shared only directly between paired devices. Pair a device first.');
      return;
    }
    if (!globalThis.navigator?.geolocation) {
      setStatus('This browser cannot read the location.');
      return;
    }
    setBusy(true);
    globalThis.navigator.geolocation.getCurrentPosition(
      (pos) => {
        const msg = makeLocationShare({
          eventId: event.id,
          title: event.title,
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          by: identity.name || 'Family member',
          now: Date.now(),
        });
        const sent = sendToPeers(msg);
        onShared(msg);
        setAnswered(new Set(answered).add(event.id));
        setStatus(sent > 0 ? `Shared with ${sent} paired device${sent === 1 ? '' : 's'}.` : 'Shared on this device; no paired device is connected right now.');
        setBusy(false);
      },
      () => {
        setStatus('The location could not be read. Nothing was shared.');
        setBusy(false);
      },
      { enableHighAccuracy: false, timeout: 15000, maximumAge: 60000 },
    );
  }

  if (prompts.length === 0 && live.length === 0) return null;

  return (
    <section class="location-panel" aria-label="Location">
      {prompts.map((e) => (
        <div key={e.id} class="location-prompt" role="group" aria-label={`Location for ${e.title}`}>
          <p>
            <strong>{e.title}</strong> is starting. Share your location with the family? Only this one time, and it expires in 2 hours.
          </p>
          <button type="button" class="primary" disabled={busy} onClick={() => share(e)}>
            Share my location
          </button>{' '}
          <button type="button" class="ghost" onClick={() => setAnswered(new Set(answered).add(e.id))}>
            Not now
          </button>
        </div>
      ))}

      {status && <p class="meta" role="status">{status}</p>}

      {live.length > 0 && (
        <ul class="location-shares" aria-label="Shared locations">
          {live.map((s) => (
            <li key={`${s.by}-${s.at}-${s.eventId}`}>
              {s.by} shared a location for {s.title}, until {new Date(s.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.{' '}
              <a href={mapLink(s.lat, s.lng)} target="_blank" rel="noopener noreferrer">Open map</a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
