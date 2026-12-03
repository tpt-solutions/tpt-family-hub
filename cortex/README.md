# tpt-cortex

An optional companion daemon for [tpt-family-hub](https://github.com/tpt-solutions/tpt-family-hub).
Cortex runs on the home network, for example as a Home Assistant add-on, and adds
Hub Mode. The app works without it. If the daemon is down, the PWA falls back to
pure peer-to-peer.

## What it does

- **Signalling.** A WebSocket endpoint (`/ws`) for room-based device discovery and
  WebRTC offer and answer exchange.
- **Room codes.** Six-digit codes that are short-lived, random, and rate limited
  on join attempts.
- **Delayed sync.** A SQLite store-and-forward queue. Messages for offline devices
  are held until they connect and acknowledge them. Payloads are opaque. The server
  never decrypts them.
- **Presigned storage.** Short-lived SigV4 URLs for Wasabi (S3-compatible). Each URL
  allows one method on one object key. Wasabi keys never leave the server.
- **Web Push reminders.** Per [ADR 0023](../docs/adr/0023-reminders-web-push.md). The
  daemon sends a generic notification and stores only a due time and an opaque tag.
- **Static hosting.** Serves the PWA build when a web directory is configured.

## Routes

| Route | Purpose |
|-------|---------|
| `GET /ws` | Signalling and delayed-sync protocol (JSON text frames) |
| `GET /api/presign` | Presigned Wasabi URL for a room member |
| `GET /api/health` | Liveness check |
| anything else | PWA static build, if configured |

## Configuration

Settings come from three sources, highest precedence first:

1. Environment variables (`TPT_*`, `WASABI_*`), for Docker and development.
2. The Home Assistant add-on options file (`/data/options.json` by default).
3. Built-in defaults.

Keys are never logged. See [addon/DOCS.md](addon/DOCS.md) for add-on options.

Example for local development:

```sh
TPT_PORT=9911 TPT_WEB_DIR=$PWD/web/dist cargo run -p tpt-cortex
curl http://localhost:9911/api/health
```

## Library and binary

The crate builds a library (`tpt_cortex`) and a binary (`tpt-cortex`). The binary
wires the library's modules together. The library can be tested without a server.

## Testing

```sh
cargo test -p tpt-cortex

# Protocol tests run the built binary over WebSockets
cargo build -p tpt-cortex
node --test cortex/tests/protocol.test.mjs
```

## Licence

Dual-licensed under [MIT](../LICENSE-MIT) or [Apache-2.0](../LICENSE-APACHE), at your option.

Dependencies follow [docs/dependency-policy.md](../docs/dependency-policy.md). Web
Push uses RustCrypto only, and `aws-sdk-rust` is excluded
([ADR 0009](../docs/adr/0009-s3-presign-without-ring.md)).

See [CHANGELOG.md](CHANGELOG.md) for release history.
