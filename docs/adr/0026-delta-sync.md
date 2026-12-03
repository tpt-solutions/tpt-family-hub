# ADR 0026: Delta sync on reconnect (state vectors)

Status: Accepted.

## Context

Every link-up used to send each device's whole Yjs document. A family's chat, lists, calendar and album
metadata grow over time, so every reconnect (a phone waking up, a hub restart, a P2P channel re-forming)
re-sent history the other side already had. The todo item "delta sync on reconnect" asked for only the
missing changes to cross the link.

## Decision

On every link-up, each side sends a **state vector** (`Y.encodeStateVector`): a compact summary of what
the device has. The vector carries a one-byte flag:

- flag 1, **announce**: the sender has just connected. The receiver replies with
  `Y.encodeStateAsUpdate(doc, stateVector)` (only the updates the sender lacks) and then with its own
  vector, flag 0.
- flag 0, **reply**: the receiver sends its diff and does not answer again.

Why both: a vector can arrive before the other side is listening (the first link-up message is lost).
Each side's own announce still gets an answer, so both ends receive what they are missing whichever
side was listening first. Duplicate updates are harmless because Yjs ignores updates it already has.

- New frame kind `FRAME_STATE = 2` in `web/src/lib/sync/presence.js`. The existing kinds are unchanged:
  `FRAME_DOC = 0` (Yjs update) and `FRAME_PRESENCE = 1`.
- `web/src/lib/sync/delta.js` builds the frames: `announceFrame`, `replyFrameFor`, `diffFrameFor`, and
  parses a vector with `parseVector`.
- P2P (`peer-sync.js`): the announce is sent in `onopen`. Replies go back on the same channel.
- Hub (`hub-transport.js`): the announce is sent to each peer on join and on `peer-joined`. Replies are
  addressed to the `from` device of the signal. Signals without `from` are not answered.
- Live edits are unchanged: each local update is still sent as a `FRAME_DOC` frame as it happens.

## Consequences

- A reconnect after a short absence sends a few hundred bytes, not the whole history. The test
  `web/test/delta-sync.test.js` checks that each side sends under a tenth of the full state after 200
  shared messages.
- Replies can arrive twice (for example, when a queued vector is delivered after a reconnect). Yjs
  ignores updates it already has, so this is harmless.
- A malformed vector throws inside the frame handler and is dropped, as other malformed frames are.
- Older builds do not understand `FRAME_STATE`. Their frame handler rejects it, so they would not
  receive the diff. Devices on this build and on older builds do not sync with each other on reconnect
  until both are updated. Live edits still flow both ways. There is no version negotiation, because the
  app is not yet released.
- The "synced" state of a message is not stored as a flag. A message written offline stays in the local
  Yjs store and is sent by the next vector exchange. The header's "Sending N" count reflects queued
  hub mail, as before.

## Limits

- Tested with a fake channel pair (including a case where the first announce is lost) and over real
  WebRTC between two browser pages on loopback (`webrtc.mjs` in the scratchpad, not in the repo). That run
  found the lost-first-vector gap: before the reply flag, B reached 310 messages and A stayed at 305.
  After the fix, both sides reach 310 and the reconnect sends about 1 KB per side against an 81 KB state.
- Not verified on real devices or across a network (only loopback).
- The hub path is tested against the in-process fake hub in `presence.test.js`, not the Rust daemon
  through `cortex/tests/`.
