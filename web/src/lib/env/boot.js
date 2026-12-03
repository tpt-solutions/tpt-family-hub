// Boot sequence: read settings, probe for the server, and resolve the mode (TPT Solutions, MIT OR Apache-2.0).

import { detectMode, DEFAULT_CANDIDATES, DEFAULT_TIMEOUT_MS } from './detect.js';
import { resolveMode, readOverride, parseLanHosts, LAN_HOSTS_KEY } from './mode.js';

/**
 * @param {{
 *   storage?: Storage|null,
 *   WebSocketImpl?: typeof WebSocket,
 *   timeoutMs?: number,
 * }} [options]
 * @returns {Promise<{ mode: 'hub'|'p2p', endpoint: string|null, source: string, override: string, probes: import('./detect.js').ProbeResult[] }>}
 */
export async function bootMode({
  storage = globalThis.localStorage,
  WebSocketImpl = globalThis.WebSocket,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const override = readOverride(storage);
  // A forced P2P override needs no probe at all, so skip the wait.
  if (override === 'p2p') {
    const resolved = resolveMode({ mode: 'p2p', endpoint: null }, override);
    return { ...resolved, override, probes: [] };
  }
  const lan = parseLanHosts(storage?.getItem(LAN_HOSTS_KEY));
  const candidates = [...DEFAULT_CANDIDATES, ...lan];
  const detection = await detectMode({ candidates, timeoutMs, WebSocketImpl });
  const resolved = resolveMode(detection, override);
  return { ...resolved, override, probes: detection.probes };
}
