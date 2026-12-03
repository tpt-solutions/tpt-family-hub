import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBackoff, watchMode, MODE_RECHECK_MS } from '../src/lib/env/reconnect.js';

test('backoff doubles from one second and stops at the sixty-second cap', () => {
  const b = createBackoff();
  const delays = Array.from({ length: 9 }, () => b.next());
  assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000]);
  assert.equal(b.attempts, 9);
});

test('backoff reset starts again from one second', () => {
  const b = createBackoff();
  b.next();
  b.next();
  b.reset();
  assert.equal(b.next(), 1000);
});

test('jitter is applied, and the cap still holds after it', () => {
  const halve = createBackoff({ jitter: (d) => d / 2 });
  assert.deepEqual([halve.next(), halve.next()], [500, 1000]);
  const grow = createBackoff({ jitter: (d) => d * 3 });
  for (let i = 0; i < 6; i++) grow.next();
  assert.equal(grow.next(), 60000, 'never above the cap');
});

test('a negative jitter result is clamped to zero', () => {
  const b = createBackoff({ jitter: () => -5 });
  assert.equal(b.next(), 0);
});

function fakeTimers() {
  const pending = [];
  return {
    setTimer: (fn, ms) => {
      const t = { ms, cleared: false };
      // Firing a timer uses it up, so it no longer counts as pending.
      t.fn = () => {
        t.cleared = true;
        fn();
      };
      pending.push(t);
      return t;
    },
    clearTimer: (t) => {
      if (t) t.cleared = true;
    },
    pending: () => pending.filter((t) => !t.cleared),
  };
}

test('in P2P mode, mode detection runs every 30 seconds until a hub appears', async () => {
  const timers = fakeTimers();
  const results = [{ mode: 'p2p' }, { mode: 'p2p' }, { mode: 'hub' }];
  const changes = [];
  let calls = 0;
  watchMode({
    mode: 'p2p',
    detect: async () => {
      calls += 1;
      return results.shift();
    },
    onChange: (m) => changes.push(m),
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });

  assert.equal(timers.pending()[0].ms, MODE_RECHECK_MS);
  for (let i = 0; i < 3; i++) {
    const t = timers.pending()[0];
    t.fn();
    await new Promise((r) => setTimeout(r, 0));
  }
  assert.equal(calls, 3);
  assert.deepEqual(changes, ['hub']);
  assert.equal(timers.pending().length, 0, 'stops once hub is found');
});

test('in hub mode there is nothing to poll', () => {
  const timers = fakeTimers();
  watchMode({ mode: 'hub', detect: async () => ({ mode: 'hub' }), onChange: () => {}, setTimer: timers.setTimer, clearTimer: timers.clearTimer });
  assert.equal(timers.pending().length, 0);
});

test('a failed detection counts as still in P2P, and the watch continues', async () => {
  const timers = fakeTimers();
  const changes = [];
  watchMode({
    mode: 'p2p',
    detect: async () => {
      throw new Error('network down');
    },
    onChange: (m) => changes.push(m),
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });
  timers.pending()[0].fn();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(changes, []);
  assert.equal(timers.pending().length, 1, 'scheduled again');
});

test('stopping the watch cancels the pending check', () => {
  const timers = fakeTimers();
  const stop = watchMode({ mode: 'p2p', detect: async () => ({ mode: 'p2p' }), onChange: () => {}, setTimer: timers.setTimer, clearTimer: timers.clearTimer });
  stop();
  assert.equal(timers.pending().length, 0);
});
