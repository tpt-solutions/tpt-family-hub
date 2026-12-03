# ADR 0014: TURN relay deferred

Status: Accepted (scope decision for Phase 1)

## Context

The todo asked whether to embed an MIT TURN implementation in tpt-cortex, or to defer it.
Strict mobile NATs (carrier-grade NAT, some corporate networks) block direct WebRTC
connections. A TURN relay fixes that, but it is a substantial protocol implementation (STUN and
TURN allocation, authentication, bandwidth limits, abuse controls).

## Decision

Defer TURN. Phase 1 uses host candidates only. Devices behind strict NAT fall back to P2P
Mode, where no relay is needed on the same Wi-Fi. The add-on guide records this limit.

## Consequences

- Hub Mode will not connect for some devices on mobile data. Phase 7 revisits this, or a TURN
  implementation that meets the licence policy is chosen then.
- No STUN servers are configured. Adding a public STUN server would send device IP addresses to a
  third party, which conflicts with the "no third-party SaaS" principle.
