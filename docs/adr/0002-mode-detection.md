# ADR 0002: Mode detection (Hub vs P2P)

Status: Accepted

## Context

On startup the PWA must decide whether a `tpt-cortex` server is reachable, and
it must fall back quickly when none is.

## Decision

- On boot, open a WebSocket to `ws://localhost:9911/ws` and to each configured LAN
  host (for example `ws://homeassistant.local:9911/ws`). The signalling path is `/ws`, the same
  endpoint tpt-cortex serves. The default timeout is
  1500 ms. Candidates are probed in parallel.
- The first candidate that opens wins: the app enters Hub Mode with that
  endpoint. If all fail or time out, the app enters P2P Mode.
- A manual override (`auto` | `hub` | `p2p`) is stored in `localStorage` under
  `tpt.modeOverride`. It exists for testing and is shown in the UI.
- The detection result is kept in a small result store. Re-probing when the
  server returns is a Phase 7 item.

## Consequences

- Worst-case startup delay in P2P Mode is the probe timeout.
- Plain `ws://` on the LAN is accepted; TLS for LAN hosts is a later decision.
