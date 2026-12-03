# ADR 0011: Magic Link format and size limit

Status: Accepted

## Context

In P2P Mode there is no server, so two devices exchange their WebRTC session
descriptions (SDP) by pasting a link into SMS or WhatsApp. The link has to survive
copy and paste, and it should fit in a short message.

## Decision

- URL: `https://hub.tpt/#join=<payload>` for an offer, `#reply=<payload>` for an answer.
  The payload sits in the fragment, so it is never sent to a server.
- Payload: URL-safe Base64 without padding, of a raw DEFLATE stream of the framed
  signal (`mesh/core/src/signal.rs`). Compression uses `flate2` with the pure-Rust
  `miniz_oxide` backend.
- Limit: the whole URL must be at most 1800 characters. Longer links are refused at
  encode time, never truncated.
- Decoder: rejects bad prefixes, bad Base64, bad compression, payloads that expand
  past 64 KiB (decompression bomb guard), and malformed frames.
- No ICE servers (no STUN or TURN) are configured in P2P Mode. The SDP therefore
  carries host candidates only, which keeps the link short. P2P connects on the same
  Wi-Fi or when the network allows it. This matches the spec's "no TURN in P2P".

## Consequences

- A typical SDP with several host candidates compresses well under the limit.
  An offer with many candidates, or a very large SDP, is refused, and the UI must
  show that clearly. The limit is measured by test, not guessed.
- The format is versioned by the one-byte frame prefix. Any wire change bumps
  `PROTOCOL_VERSION`.
