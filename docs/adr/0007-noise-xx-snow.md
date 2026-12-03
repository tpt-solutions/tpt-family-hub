# ADR 0007: Noise XX via `snow`, with the MIT resolution

Status: Accepted

## Context

The mesh needs Noise XX for peer authentication and encryption. Writing our own
handshake would be a security risk. `snow` is the mature Rust Noise
implementation, and it is dual-licensed `MIT OR Apache-2.0`.

## Decision

Use `snow` and resolve it to its MIT clause. Build with `default-features = false`
and enable only the feature flags whose dependencies are MIT-compatible (checked
with `cargo deny check licenses`). The enabled features are recorded here once fixed.

## Consequences

- Our own code does not implement the Noise state machine.
- Each `snow` update needs a licence re-check, because feature defaults can change.
