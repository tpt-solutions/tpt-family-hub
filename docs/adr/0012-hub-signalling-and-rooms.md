# ADR 0012: Hub signalling, delayed-sync queue, and room codes

Status: Accepted

## Context

In Hub Mode, `tpt-cortex` relays WebRTC signalling, stores messages for devices that are
offline, admits devices with a 6-digit room code, and mints presigned Wasabi URLs.

## Decision

- One WebSocket endpoint, `/ws`, speaking JSON messages with an `op` field. Payloads are
  opaque to the server.
- Rooms: codes come from the OS RNG with rejection sampling, so there is no modulo bias.
  A room lasts 24 hours. Failed joins are limited to 5 per client address per 10 minutes.
  Successful joins are not counted.
- Delayed sync: messages for an offline device go into SQLite. They are delivered when that
  device joins, and removed only when the recipient acks them. A device can only ack its own
  mail. Messages older than 7 days are purged hourly.
- Presigned URLs: `/api/presign` requires the caller to be a room member. Lifetime is capped at
  3600 seconds. The default is 900. Wasabi keys never leave the daemon.
- Device identity is self-declared in this version. The server does not verify it. The room
  code gates admission, and the Noise XX handshake in the PWA verifies peers. Server-side
  authentication is a later step.

## Consequences

- Rate limiting is per client address. Devices on one Wi-Fi share an address, so a
  mistyped code can delay other family members for up to 10 minutes. Documented in the add-on
  guide. A per-device limit would need authenticated devices first.
- The protocol is verified end to end by `cortex/tests/protocol.test.mjs`, which runs the built
  binary.
