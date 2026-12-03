# ADR 0025: Room persistence in the daemon

Status: Accepted.

## Context

Hub Mode groups devices into a family room by a 6-digit code (ADR 0012). The daemon kept rooms in
memory, so a restart of the add-on dropped every room. Devices reconnected, but their rejoin failed
and they had to be told to enter the code again. The degradation test (`cortex/tests/degrade.test.mjs`)
showed this, and ADR 0024 recorded it as an open defect.

Two fixes were possible: keep rooms in memory and have the app recreate them, or save them. The app
cannot recreate a room with the same code, and the family would have to read a new code aloud. So the
daemon saves them.

## Decision

Rooms are saved to the same SQLite file as the delayed-sync queue (`/data/cortex.sqlite3`):

- `rooms(code PRIMARY KEY, created, expires)`
- `room_members(code, device, PRIMARY KEY(code, device))`

The daemon writes a row when a room is created, adds a member row when a device creates or joins,
and loads every unexpired room at start-up (`Queue::load_rooms`, then `Rooms::restore`). The
housekeeping task, which already runs hourly, deletes expired rooms (`Queue::purge_rooms`) before it
purges old queued mail.

The 24-hour TTL (`ROOM_TTL_SECS`) is unchanged and is measured from creation. A room that has expired
is not restored, so after 24 hours devices must enter the code again.

The failed-code limit (ADR 0012, 5 wrong codes in 10 minutes) is still held in memory. A restart
clears it. That is accepted: a restart is rare, and the limit only slows guessing.

## Consequences

- After a restart, transports rejoin and `roomLost` stays false. `roomLost` is still reported for an
  expired or unknown room, and the app shows a notice asking for the code.
- The daemon stores device ids and room codes on disk. Before this change they were only in memory.
  The add-on documentation already says the server sees which devices share a room. Room codes on
  disk are as sensitive as the codes themselves, so the data directory must stay private to the add-on.
- Members are never removed from a room except by expiry. A device that leaves the family keeps its
  membership until the room expires. Removing a member needs a separate decision.
- Tests: `cortex/src/queue.rs` and `cortex/src/rooms.rs` unit tests for save, load, and purge;
  `cortex/tests/degrade.test.mjs` for the restart case, which now passes.
- Not changed: device identity is still not authenticated by the daemon (ADR 0012). Anyone with a room
  code can join it.
