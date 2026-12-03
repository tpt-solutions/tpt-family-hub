# tpt-family-mesh-core

Transport primitives for [tpt-family-hub](https://github.com/tpt-solutions/tpt-family-hub),
a private, local-first family hub. This crate holds the protocol logic that both
the browser app and native tools share. It compiles to WebAssembly for the PWA.

It does no I/O. It has no sockets, timers, or WebRTC. The caller supplies those
and passes the results in.

## What it provides

| Module | Purpose |
|--------|---------|
| `signal` | Framed signalling messages: SDP offer and answer, ICE candidates |
| `magic_link` | Compressed, URL-safe encoding of signals for SMS or WhatsApp exchange (P2P Mode) |
| `noise` | Noise XX handshake and transport encryption, via [`snow`](https://crates.io/crates/snow) |
| `peer` | Per-peer connection state machine with bounded retry |
| `mesh` | Full-mesh bookkeeping, with deterministic duplicate-link resolution |
| `dm` | End-to-end encrypted direct messages (X25519, HKDF-SHA256, ChaCha20-Poly1305) |
| `vault` | Family vault key derivation (Argon2id) and sealing |
| `wasm` | WebAssembly bindings, built with the `wasm` feature |

## Usage

```toml
[dependencies]
tpt-family-mesh-core = { git = "https://github.com/tpt-solutions/tpt-family-hub", package = "tpt-family-mesh-core" }
```

The crate is not published to crates.io (`publish = false`).

Magic Link round trip:

```rust
use tpt_family_mesh_core::magic_link::{decode, encode, LinkKind};
use tpt_family_mesh_core::signal::Signal;

let offer = Signal::Offer { sdp: "v=0...".into() };
let url = encode(LinkKind::Join, &offer)?;      // paste into SMS or WhatsApp
let (kind, decoded) = decode(&url)?;            // kind == LinkKind::Join
```

Links over `MAX_LINK_LEN` characters are rejected at encode time. They are never
sent truncated.

## Features

- `wasm`: enables the `wasm-bindgen` bindings. Off by default.

On `wasm32-unknown-unknown`, `getrandom` uses the browser's `wasm_js` source.
Build the browser package with `wasm-pack` (see the repository README).

## Licence

Dual-licensed under [MIT](../../LICENSE-MIT) or [Apache-2.0](../../LICENSE-APACHE), at your option.

Dependencies are restricted to MIT, BSD, Zlib, ISC, Unlicense, or CC0 licences.
Dual-licensed dependencies are resolved to their MIT clause. See
[docs/dependency-policy.md](../../docs/dependency-policy.md).

## Testing

```sh
cargo test -p tpt-family-mesh-core
```

See [CHANGELOG.md](CHANGELOG.md) for release history.
