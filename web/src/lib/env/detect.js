// Environment detection (TPT Solutions, MIT OR Apache-2.0). See docs/adr/0002-mode-detection.md.
//
// Probes ws://localhost:9911 and any configured LAN hosts in parallel. The
// first candidate that opens wins; if none opens before the timeout, the app
// falls back to P2P Mode.

export const DEFAULT_PORT = 9911;
export const DEFAULT_TIMEOUT_MS = 1500;
export const SIGNAL_PATH = '/ws';
export const DEFAULT_CANDIDATES = [`ws://localhost:${DEFAULT_PORT}${SIGNAL_PATH}`];

/**
 * @typedef {Object} ProbeResult
 * @property {string} url
 * @property {boolean} ok
 * @property {number} latencyMs
 * @property {string} [error]
 */

/**
 * @typedef {Object} Detection
 * @property {'hub'|'p2p'} mode
 * @property {string|null} endpoint  The winning URL in Hub Mode, else null.
 * @property {ProbeResult[]} probes
 */

/**
 * Open a WebSocket to `url` and report whether it connected within `timeoutMs`.
 * The socket is closed as soon as it opens; this only checks reachability.
 *
 * @param {string} url
 * @param {{ timeoutMs?: number, WebSocketImpl?: typeof WebSocket, now?: () => number }} [options]
 * @returns {Promise<ProbeResult>}
 */
export function probe(url, { timeoutMs = DEFAULT_TIMEOUT_MS, WebSocketImpl = globalThis.WebSocket, now = Date.now } = {}) {
  const started = now();
  return new Promise((resolve) => {
    if (!WebSocketImpl) {
      resolve({ url, ok: false, latencyMs: 0, error: 'WebSocket unavailable' });
      return;
    }
    let settled = false;
    let socket;
    const finish = (ok, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket?.close();
      } catch {
        // Closing a socket that never opened can throw in some browsers; ignore.
      }
      resolve({ url, ok, latencyMs: now() - started, ...(error ? { error } : {}) });
    };
    const timer = setTimeout(() => finish(false, 'timeout'), timeoutMs);
    try {
      socket = new WebSocketImpl(url);
    } catch (err) {
      finish(false, err?.message ?? 'invalid URL');
      return;
    }
    socket.onopen = () => finish(true);
    socket.onerror = () => finish(false, 'connection error');
    socket.onclose = () => finish(false, 'closed');
  });
}

/**
 * Probe every candidate in parallel and decide the mode.
 *
 * @param {{ candidates?: string[], timeoutMs?: number, WebSocketImpl?: typeof WebSocket, now?: () => number }} [options]
 * @returns {Promise<Detection>}
 */
export async function detectMode({ candidates = DEFAULT_CANDIDATES, ...rest } = {}) {
  const probes = await Promise.all(candidates.map((url) => probe(url, rest)));
  // Keep the candidate order as the tie-break so the choice is deterministic.
  const winner = candidates.find((url) => probes.find((p) => p.url === url)?.ok);
  if (winner) {
    return { mode: 'hub', endpoint: winner, probes };
  }
  return { mode: 'p2p', endpoint: null, probes };
}
