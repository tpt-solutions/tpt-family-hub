# ADR 0024: Presence, reconnect, backup, and degradation

Status: Accepted. The room-loss defect found by the degradation test is fixed by ADR 0025.

## Context

Phase 3 asks for live presence: who is on which screen, and what they are ticking. Phase 7 asks for
reconnect with mode re-detection, backup and restore, and tests of degradation when the hub dies.

## Decision

**Presence is ephemeral and is never a document.** It is never written to the Yjs document and never
stored. Each device broadcasts `{ deviceId, name, view, listId, itemId, itemText, at }`:

- at most once every 2 seconds, and immediately on change (a burst of changes is coalesced);
- a heartbeat every 5 seconds, so an idle device stays visible;
- a peer is dropped after 15 seconds of silence;
- a received message older than 15 seconds by the receiver's clock is ignored (the hub may queue
  presence for an offline peer, and a queued message from long ago must not look current).

**Framing.** Both transports now carry a one-byte kind before the body: `0` is a Yjs update, `1` is
presence JSON (`web/src/lib/sync/presence.js`). The hub sends both as the `payload` of a `signal`;
the data channel sends both as binary messages. Existing document behaviour is unchanged apart from
the prefix byte.

**Presence is not counted as pending.** The hub's pending count (the "Sending N" indicator) tracks
only document sends. Presence has its own inflight entries, so the daemon's FIFO replies stay aligned.

**Reconnect** (`web/src/lib/env/reconnect.js`). Backoff doubles from 1 second to a 60-second cap, with
jitter applied before the cap. While in P2P Mode, mode detection runs every 30 seconds and stops as
soon as a hub answers. Hub Mode is not polled; the hub socket's own reconnect covers it.

**Backup** (`web/src/lib/backup/backup.js`). A JSON file with a format name and version (`1`), the
export time, the Yjs document as base64, and the meta records except the device identity. The file
says that a restore needs a new identity, and that the vault stays encrypted. Import rejects unknown
versions, malformed base64, and any update that is not a valid Yjs document, before anything is
applied. Import only returns the state; the caller persists it.

## Consequences

- Presence reaches peers without touching the document or the daemon's storage, except that the
  daemon may queue a presence message for an offline peer until that peer rejoins. The receiver's
  staleness check drops those.
- **Rooms survive a daemon restart.** Room codes and membership are saved to SQLite (ADR 0025), so
  after a restart the transports rejoin and `roomLost` stays false. `roomLost: true` still appears when
  a room has expired or was never saved, and the app then asks for the code again.
  `cortex/tests/degrade.test.mjs` checks the restart case.
- The backup file contains chat and lists in plain form, because the Yjs document does. Backups should
  be treated as private.
- Reconnect and mode detection need the lead to wire them into the app shell (see the review notes).
