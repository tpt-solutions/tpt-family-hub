# ADR 0029: Presign authorisation by room-code proof

Status: Accepted. Replaces the device-id-only check in tpt-cortex's `/api/presign`.

## Context

`GET /api/presign` checked only that the `device` parameter was in the room's member list. Device ids are
shared around the family (magic links, chat), so anyone with a member's device id and the room code could mint
presigned GET and PUT URLs for any key. Any member could also presign any bucket key.

The daemon has no device key it can check a signature against: device identities are X25519 (ADR 0003), which
cannot sign. Adding a signing key means a new identity and a migration. This ADR takes the smaller step that the
existing secrets allow.

## Decision

- Every presign request carries `ts` (Unix seconds) and `proof`: HMAC-SHA256 keyed by the **room code**, over the
  text `tpt-presign-v1\n<device>\n<method lowercase>\n<key>\n<ts>`, as lowercase hex.
  The room code is already the family's shared secret, and every member holds it.
- The daemon accepts a request only when, in this order: the client is under the failure limit; the proof is
  correct (constant-time check); `ts` is within 300 seconds of the server's clock; and the device is a member.
- Every refused check counts as a failed attempt for that client address, using the same limit as joins
  (5 failures per 10 minutes). The 6-digit code therefore cannot be guessed through this route.
- Keys containing a newline are refused, so the signed text is unambiguous.

## Consequences

- A device id alone no longer authorises a presign. An attacker needs the room code as well.
- A captured request cannot be replayed after 300 seconds, and it is bound to one device, method and key.
- Device clocks more than 5 minutes out will see "the request time is too far from the server's clock". The web
  client uses the device clock, so a badly wrong clock blocks uploads and downloads in Hub Mode.
- Any member still knows the room code and so can presign any key. That is unchanged: the room is the trust
  boundary. Limiting keys per member would need per-member keys, which is the signing-key change above.

## Limits

- The room code is a shared secret. Anyone who learns it can join the room, and this ADR does not change that.
  Rotating the code means a new room.
- Verified with Rust unit and end-to-end tests (`cortex/src/rooms.rs`, `cortex/src/server.rs`), the cortex protocol
  test against a freshly built binary, and a web test that recomputes the proof with Node's HMAC.
- Still not tested against a live Wasabi bucket.
