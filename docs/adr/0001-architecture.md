# ADR 0001: Dual-mode architecture

Status: Accepted

## Context

The family hub must keep working when the home server is down, and must never
fail completely because infrastructure is missing. Cloud media (Wasabi) is
optional.

## Decision

The PWA (Preact, see ADR 0015) runs in one of two modes, chosen at startup:

- **Hub Mode:** `tpt-cortex` on the LAN (Home Assistant add-on first, Synology
  later) provides WebSocket signalling, a TURN relay, a delayed-sync message
  queue, and a pre-signed URL minter for Wasabi. Full-mesh WebRTC still carries
  the data between devices.
- **P2P Mode:** no server. Devices connect with Magic Links (SDP exchanged by
  copy/paste through SMS or WhatsApp). Data lives in IndexedDB.

Shared state is a single Yjs document persisted through our own IndexedDB
wrapper. Transport, identity, and crypto live in `tpt-family-mesh-core`, compiled
to WebAssembly. The server (`tpt-cortex`) is optional and never holds plaintext
vault data.

Monorepo layout: `web/` (PWA), `mesh/` (Rust to Wasm), `cortex/` (Rust daemon),
`tools/` (licence audit), `docs/`.

## Consequences

- Every feature has a P2P path. Hub Mode only adds convenience.
- The server is a trust boundary for metadata but not for content.
- There are two code paths for sync and media. Both need tests.
