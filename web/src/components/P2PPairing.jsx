// "Add device via Magic Link": shown in P2P Mode only.
// Two roles on one screen: start a link (the device adding a new one) or answer one (the device that was sent a link).
import { useRef, useState } from 'preact/hooks';
import { createJoinLink, createReplyLink, acceptReplyLink, copyText, shareText } from '../lib/p2p/magic-link.js';

function newPeer() {
  // No ICE servers: host candidates only, so no address goes to a third party.
  return new RTCPeerConnection({ iceServers: [] });
}

/** @param {{ onChannel: (channel: RTCDataChannel) => void }} props */
export function P2PPairing({ onChannel }) {
  const [open, setOpen] = useState(false);
  const [role, setRole] = useState(null); // 'start' | 'answer'
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [outgoing, setOutgoing] = useState('');
  const [incoming, setIncoming] = useState('');
  const pcRef = useRef(null);

  async function run(label, fn) {
    setBusy(true);
    setError('');
    setStatus(label);
    try {
      await fn();
    } catch (err) {
      setError(err?.message ?? String(err));
    } finally {
      setBusy(false);
      setStatus('');
    }
  }

  function resetPeer() {
    pcRef.current?.close();
    pcRef.current = newPeer();
    return pcRef.current;
  }

  const startLink = () => {
    setRole('start');
    return run('Creating link…', async () => {
      setOutgoing(await createJoinLink(resetPeer(), { onChannel }));
    });
  };

  const answerLink = () =>
    run('Creating reply…', async () => {
      setOutgoing(await createReplyLink(resetPeer(), incoming, { onChannel }));
    });

  const finishPairing = () =>
    run('Connecting…', async () => {
      if (!pcRef.current) throw new Error('Create a link first.');
      await acceptReplyLink(pcRef.current, incoming);
      setOutgoing('');
      setIncoming('');
    });

  async function copy() {
    const ok = await copyText(outgoing);
    setStatus(ok ? 'Copied.' : 'Copy is not available here. Select the link and copy it by hand.');
  }

  async function share() {
    const result = await shareText(outgoing);
    if (result === 'unsupported') setStatus('Sharing is not available here. Use Copy instead.');
  }

  function close() {
    pcRef.current?.close();
    pcRef.current = null;
    setOpen(false);
    setRole(null);
    setOutgoing('');
    setIncoming('');
    setError('');
    setStatus('');
  }

  return (
    <section class="pairing" aria-labelledby="pairing-title">
      <h2 id="pairing-title">Add a device</h2>

      {!open ? (
        <button type="button" class="primary" onClick={() => setOpen(true)}>
          Add device via Magic Link
        </button>
      ) : (
        <>
          <div class="row" role="group" aria-label="Choose a step">
            <button type="button" class={role === 'start' ? 'selected' : ''} onClick={startLink} disabled={busy}>
              I'm adding a new device
            </button>
            <button type="button" class={role === 'answer' ? 'selected' : ''} onClick={() => setRole('answer')} disabled={busy}>
              Someone sent me a link
            </button>
            <button type="button" class="ghost" onClick={close}>
              Close
            </button>
          </div>

          {role === 'start' && outgoing && (
            <>
              <p>Send this link to the other device by SMS or WhatsApp, then paste the reply it sends back.</p>
              <textarea readOnly rows={4} aria-label="Your link" value={outgoing} />
              <div class="row">
                <button type="button" onClick={copy}>Copy link</button>
                <button type="button" onClick={share}>Share</button>
              </div>
              <label for="reply-in">Paste the reply link</label>
              <textarea
                id="reply-in"
                rows={3}
                value={incoming}
                onInput={(e) => setIncoming(e.currentTarget.value)}
                placeholder="https://hub.tpt/#reply=…"
              />
              <button type="button" class="primary" onClick={finishPairing} disabled={busy || !incoming}>
                Connect
              </button>
            </>
          )}

          {role === 'answer' && (
            <>
              <label for="join-in">Paste the link you received</label>
              <textarea
                id="join-in"
                rows={3}
                value={incoming}
                onInput={(e) => setIncoming(e.currentTarget.value)}
                placeholder="https://hub.tpt/#join=…"
              />
              <button type="button" class="primary" onClick={answerLink} disabled={busy || !incoming}>
                Make reply link
              </button>
              {outgoing && (
                <>
                  <p>Send this reply link back to the other device.</p>
                  <textarea readOnly rows={4} aria-label="Your reply link" value={outgoing} />
                  <div class="row">
                    <button type="button" onClick={copy}>Copy reply</button>
                    <button type="button" onClick={share}>Share</button>
                  </div>
                </>
              )}
            </>
          )}

          {status && <p class="meta" role="status">{status}</p>}
          {error && <p class="error" role="alert">{error}</p>}
        </>
      )}
    </section>
  );
}
