# ADR 0016: hyper and tokio-tungstenite replace axum

Status: Accepted. Resolves the `sync_wrapper` issue in [ADR 0013](0013-open-licence-decisions.md).

## Context

`sync_wrapper 1.0.2` is Apache-2.0 only, and axum 0.8 depends on it. Apache-2.0 on its own
is forbidden. The other option in ADR 0013 was a named exception, which would have kept the
forbidden licence in the daemon.

## Decision

Serve HTTP with **hyper 1** (MIT) directly, with `hyper-util`, `http-body-util` and `bytes`
(all MIT), and upgrade `/ws` with **tokio-tungstenite 0.29** (MIT). Also:

- Static files are served by our own handler (`cortex/src/server.rs`). It decodes the
  path, refuses `..`, root and drive-prefix components and backslashes, and maps extensions
  to content types. It is covered by unit tests.
- Query strings are parsed by hand with `percent-encoding` (MIT OR Apache-2.0, resolved to MIT).
- WebSocket upgrade keys are derived with tungstenite's `derive_accept_key`.

## Consequences

- The daemon has no framework. The HTTP surface is small (four routes), so this stays manageable.
- `serde_json` and `ryu` stay, as ADR 0013 decided.
- The protocol suite (`cortex/tests/protocol.test.mjs`) passed unchanged after the rewrite,
  which is the evidence that behaviour is preserved.
