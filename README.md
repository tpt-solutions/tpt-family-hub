# tpt-family-hub

A private family hub: a PWA for chat, shared lists, calendar, photos, and a
family vault. It works in two modes.

- **Hub Mode.** A `tpt-cortex` server on the home network (Home Assistant add-on
  first) handles device discovery, delayed sync, and optional Wasabi photo storage.
- **P2P Mode.** No server. Devices link with Magic Links sent by SMS or WhatsApp,
  and data stays in IndexedDB.

No third-party SaaS handles core logic. Everything is local-first.

Licence: our code is **MIT OR Apache-2.0** (TPT Solutions). Inbound dependencies
must be MIT, BSD-2/3, Zlib, ISC, Unlicense, or CC0. See
[docs/dependency-policy.md](docs/dependency-policy.md).

## Layout

| Path | What it is |
|------|------------|
| `web/` | Preact PWA (Vite 6, JSX, plain JavaScript with JSDoc) |
| `mesh/core/` | `tpt-family-mesh-core`: Magic Link codec, signalling frames, Noise XX (via `snow`), peer state machine, full-mesh bookkeeping. Compiles to WebAssembly |
| `cortex/` | `tpt-cortex`: optional daemon. WebSocket signalling and delayed-sync queue (SQLite), room codes, SigV4 presigned Wasabi URLs, serves the PWA |
| `cortex/addon/` | Home Assistant add-on files and Dockerfile |
| `tools/` | Licence audit for npm (`licence-audit.mjs`) and the Hub Mode browser check (`e2e/hub-mode.mjs`) |
| `docs/` | Dependency policy and Architecture Decision Records (`docs/adr/`) |

## Build and test

Requires Node 22, Rust 1.87 or later, and `wasm-pack` for the browser package.

```sh
# Rust: mesh core and cortex (unit tests)
cargo test -p tpt-family-mesh-core
cargo test -p tpt-cortex

# Mesh WebAssembly package for the PWA
wasm-pack build mesh/core --target web --release --out-dir ../pkg --out-name tpt_family_mesh --features wasm

# Web app
cd web
npm ci
npm test                 # unit tests (node:test)
npm run build            # production build in web/dist
cd ..

# Daemon protocol tests (runs the built binary over WebSockets)
cargo build -p tpt-cortex
node --test cortex/tests/protocol.test.mjs

# Licence gates
node tools/licence-audit.mjs web/node_modules
cargo deny check licenses
```

Run the daemon with the app, then check that the app switches to Hub Mode:

```sh
TPT_PORT=9911 TPT_WEB_DIR=$PWD/web/dist cargo run -p tpt-cortex
node tools/e2e/hub-mode.mjs http://localhost:9911/ hub
```

## Status

Phase 0 (foundation and licence guardrails) and Phase 1 (PWA shell, local state,
mesh core, and Hub foundations) are built and tested in code. Device tests
(iOS Safari, Android Chrome, carrier NAT), a Home Assistant install, and a real
Wasabi bucket are still to do. Phases 2 to 7 are not started. See `todo.md`.

Both licence gates pass. The Svelte and axum replacements are recorded in
[ADR 0015](docs/adr/0015-preact-replaces-svelte.md) and [ADR 0016](docs/adr/0016-hyper-replaces-axum.md).
