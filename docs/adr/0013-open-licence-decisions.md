# ADR 0013: Open licence decisions (Rust side)

Status: Resolved. Licences: option 1 (Unicode-3.0 and BSL-1.0 allowed, see deny.toml). axum: option 2 (see [ADR 0016](0016-hyper-replaces-axum.md)).

## Context

`cargo deny check licenses` fails on three crates in the current build. Each one sits behind a
dependency we chose on purpose, so they cannot be dropped without a wider change.

| Crate | Licence | Why it is in the build | Problem |
|-------|---------|------------------------|---------|
| `sync_wrapper 1.0.2` | Apache-2.0 only | `axum` 0.8 (HTTP and WebSocket server) | Apache-2.0 on its own is forbidden |
| `ryu 1.0.23` | Apache-2.0 OR BSL-1.0 | `serde_json` (protocol JSON), `serde_urlencoded` (axum) | BSL-1.0 is not on the allow-list |
| `unicode-ident 1.0.27` | (MIT OR Apache-2.0) AND Unicode-3.0 | Every Rust procedural macro (serde derive, tokio, wasm-bindgen) | Unicode-3.0 is not on the allow-list |

The `ryu` clause can be chosen for `ryu`'s dependency `serde_json`, but both options are
non-MIT. Options `Apache-2.0` and `BSL-1.0` are both outside the list.

## Options

1. **Allow Unicode-3.0 and BSL-1.0.** Both are permissive, OSI-approved licences that work like
   MIT, with no copyleft. This unblocks `unicode-ident` and `ryu`. It is the smallest change, and
   our recommendation.
2. **Replace axum** with `hyper` and `tokio-tungstenite` directly. `hyper` does not use
   `sync_wrapper`. This is a rewrite of `cortex/src/server.rs`, roughly 200 lines, and it still
   leaves `ryu` for `serde_json`, so option 1 is needed anyway.
3. **Accept a named exception** for `sync_wrapper` only, recorded in `deny.toml` with this ADR as
   the reason. Keeps axum.

## Consequences until decided

`cargo deny check licenses` fails, so the CI licence job is red. That is intended.
