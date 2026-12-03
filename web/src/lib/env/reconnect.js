// Reconnect and mode re-detection (TPT Solutions, MIT OR Apache-2.0).
// Pure scheduling: no timers run until a caller uses them, and the clock and jitter are injectable.
// Rules: docs/adr/0024-presence-backup-reliability.md.

export const BACKOFF_BASE_MS = 1000;
export const BACKOFF_CAP_MS = 60_000;
export const MODE_RECHECK_MS = 30_000;

/**
 * Exponential backoff: each call returns the next delay, doubling from `baseMs` up to `capMs`.
 * `jitter(delay)` may adjust the delay (for example to spread out a crowd of devices returning at once);
 * the cap is applied after jitter, so a delay never exceeds `capMs`.
 */
export function createBackoff({ baseMs = BACKOFF_BASE_MS, capMs = BACKOFF_CAP_MS, jitter = (d) => d } = {}) {
  let attempt = 0;
  return {
    next() {
      const raw = Math.min(capMs, baseMs * 2 ** attempt);
      attempt += 1;
      return Math.min(capMs, Math.max(0, Math.round(jitter(raw))));
    },
    reset() {
      attempt = 0;
    },
    get attempts() {
      return attempt;
    },
  };
}

/**
 * Watch for a daemon that comes back while the app is in P2P Mode. Every `intervalMs`, runs `detect()`;
 * when it reports 'hub', calls onChange('hub') and stops. Hub Mode is not polled: the hub socket's own
 * reconnect handles that. Returns a stop function.
 *
 * @param {{
 *   mode: 'hub'|'p2p',
 *   detect: () => Promise<{ mode: 'hub'|'p2p' }>,
 *   onChange: (mode: 'hub') => void,
 *   intervalMs?: number,
 *   setTimer?: typeof setTimeout,
 *   clearTimer?: typeof clearTimeout,
 * }} options
 */
export function watchMode({ mode, detect, onChange, intervalMs = MODE_RECHECK_MS, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let timer = null;
  let stopped = false;

  const schedule = () => {
    if (stopped) return;
    timer = setTimer(check, intervalMs);
  };

  async function check() {
    timer = null;
    if (stopped) return;
    let result;
    try {
      result = await detect();
    } catch {
      result = { mode: 'p2p' };
    }
    if (stopped) return;
    if (result?.mode === 'hub') {
      stopped = true;
      onChange('hub');
      return;
    }
    schedule();
  }

  if (mode === 'p2p') schedule();

  return () => {
    stopped = true;
    if (timer !== null) clearTimer(timer);
    timer = null;
  };
}
