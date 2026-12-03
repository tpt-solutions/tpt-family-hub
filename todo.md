# tpt-family-hub v0.2 — Project Todo

Owner: TPT Solutions
Outbound licence: MIT OR Apache-2.0 (our own code)
Inbound deps: MIT, BSD-2/3, Zlib, ISC, Unlicense, CC0 only. Apache-2.0-only deps are forbidden. Dual MIT/Apache crates are allowed only when resolved to the MIT clause.

Decisions locked in:
- PWA served both by tpt-cortex on the LAN and from a public static host
- tpt-cortex in Rust; Home Assistant add-on ships first, Synology later
- Frontend: Preact (MIT), replacing Svelte (ADR 0015)
- Monorepo: `web/`, `mesh/` (Rust to Wasm), `cortex/` (Rust daemon), `tools/` (licence audit)
- Phase 2 app order: Chat, Lists, Calendar, Album, Vault
- Crypto: MIT-only resolutions; flag anything with no MIT option before adding it
- Own zero-dependency IndexedDB wrapper; Yjs updates persisted through it
- Full-mesh P2P topology
- Targets: Android Chrome, iOS Safari (PWA), desktop browsers
- Identity: per-device keypair, admitted with the 6-digit room code
- Vault: no recovery path; warn at setup

---

## Phase 0 — Foundation & Licence Guardrails

- [x] Create monorepo layout: `web/`, `mesh/`, `cortex/`, `tools/`, `docs/`
- [x] Add root `LICENSE-MIT` and `LICENSE-APACHE` with TPT Solutions copyright
- [x] Add dual-licence headers and `Cargo.toml` / `package.json` licence fields (`MIT OR Apache-2.0`)
- [x] Add `.gitignore`, editor config, and `README.md` (project overview, both modes) (README written)
- [x] Initialise git repository and first commit (already done before this run)
- [x] Write `tools/` licence audit script (npm side: `license-checker` or equivalent, MIT-compatible allow-list) (zero-dependency script)
- [x] Add `deny.toml` for cargo-deny: allow-list = MIT, BSD-2, BSD-3, Zlib, ISC, Unlicense, CC0; deny = Apache-2.0-only, GPL, AGPL, MPL, proprietary (Rust side currently fails on three crates, ADR 0013)
- [x] Add MIT-resolution config for dual-licensed crates (`default-features = false`, MIT-only feature flags) (applied to snow, base64, flate2; see ADR 0007)
- [x] Wire licence audit into CI (fail build on forbidden licence) (workflow added; currently fails on the open decisions, ADRs 0008 and 0013)
- [x] Add `docs/dependency-policy.md` recording the allow-list and resolution rules
- [x] Add `docs/adr/` folder with first ADRs: architecture, mode detection, identity model

---

## Phase 1 — Core Shell, Local State, Mesh & Hub Foundations (Weeks 1-4)

### Milestone 1 — Core PWA Shell & Local State (Week 1)

- [x] Scaffold Svelte project in `web/` (Vite, TypeScript) (done as a Preact app in plain JavaScript with JSDoc: ADR 0004, ADR 0006, ADR 0015)
- [x] Add licence linting to the web build (npm audit + allow-list check) (allow-list check fails on ADR 0008)
- [x] Implement zero-dependency IndexedDB wrapper (`web/src/lib/db/`): open, transactions, get/put/delete, cursor, blob storage
- [x] Unit tests for IndexedDB wrapper (fake-indexeddb is dev-only; confirm MIT/ISC licence) (in-house fake, ADR 0010; fake-indexeddb is Apache-2.0 and was dropped)
- [x] Storage-quota and eviction detection (iOS Safari specific), with warning surface (iOS Safari not yet tested on a device)
- [x] Persist a placeholder Yjs document through the wrapper (update log, snapshot compaction)
- [x] Environment detection module: probe `ws://localhost:9911` and LAN host (configurable), timeout, result store
- [x] Mode-aware boot: Hub Mode vs P2P Mode, with a manual override toggle for testing
- [x] Basic app shell UI: bottom tab bar (Chat, Lists, Calendar, Album, Vault) with side drawer fallback
- [x] Mode indicator in UI (Hub / P2P)
- [x] Service worker and web app manifest (installable on Android, iOS, desktop) (offline load verified in headless Chrome; install not yet tested on devices)
- [x] Offline test: app loads and runs with network disabled (headless Chrome with the server stopped)

### Milestone 2 — tpt-family-mesh Wasm & Magic Link (Weeks 2-3)

- [x] Scaffold `mesh/` Rust crate (`tpt-family-mesh-core`) targeting `wasm32-unknown-unknown`
- [x] Select Noise XX implementation with MIT-only resolution; document choice in ADR (snow, ADR 0007)
- [x] Implement Noise XX handshake in `tpt-family-mesh-core` (or MIT-licensed vendored equivalent) (via snow; our code wraps it)
- [x] Implement WebRTC SDP/ICE framing in the mesh core (signalling frames; WebRTC calls are in web/src/lib/p2p)
- [x] Build wasm-bindgen bindings and npm package for the PWA (mesh/core/src/wasm.rs; wasm-pack output in mesh/pkg)
- [x] Compress and URL-safe Base64-encode SDP offers and answers (define compression format and max URL length) (ADR 0011)
- [x] Magic Link encode: `https://hub.tpt/#join=...` with offer
- [x] Magic Link decode and reply-URL generation (answer)
- [x] Copy-to-clipboard and native share sheet UX (SMS / WhatsApp) (web/src/lib/p2p, shown in P2P Mode)
- [x] Peer connection state machine: offering, answering, connected, failed, retry (core logic; not yet driving live WebRTC connections)
- [x] Full-mesh topology: connect every device to every other device, with duplicate-link handling (bookkeeping and duplicate-link rule in core; not yet driving live connections)
- [x] Delayed sync: store `synced: false` messages locally; delta sync on reconnect (state-vector exchange on every link-up, ADR 0026; no explicit `synced` flag: unsent changes stay in the local Yjs store and go out on the next exchange)
- [ ] Verify pure P2P delayed sync: send message, kill app, reconnect via Magic Link, confirm delivery
- [ ] Verify across Android Chrome, iOS Safari, and desktop
- [ ] Test on mobile carrier NAT (no TURN available in P2P mode; document expected failures)

### Milestone 3 — tpt-cortex Home Assistant Add-on (Week 4)

- [x] Scaffold `cortex/` Rust daemon (async runtime and HTTP/WebSocket server, MIT or MIT-resolved deps only)
- [x] Implement minimal S3 SigV4 pre-signing using `ring` (ISC/MIT) for HMAC-SHA256; no `aws-sdk-rust` (hmac and sha2 instead of ring, ADR 0009; needs confirmation)
- [x] Pre-signed PUT and GET URL minting with expiry limits (verified against the AWS SigV4 example vector)
- [x] Wasabi credential isolation: keys read from add-on config and never sent to the PWA
- [x] WebSocket signaling endpoint (SDP/ICE relay between devices in a room)
- [x] 6-digit room code: create, join, expiry, rate limiting on join attempts
- [x] Message queue (SQLite) for offline delayed sync: store, pull-on-connect, delete on ack (server-side; verified by cortex/tests/protocol.test.mjs)
- [x] Serve the PWA static build from the daemon (LAN copy)
- [x] TURN relay for strict mobile NATs (scope decision: embed MIT TURN implementation or defer) (deferred, ADR 0014)
- [x] Create `config.json` for the Home Assistant add-on
- [ ] Create Dockerfile for the add-on (multi-arch: amd64, aarch64) (`cortex/addon/Dockerfile` written; the image is not built yet: Docker Desktop was not running, and multi-arch needs buildx. `cargo test -p tpt-cortex` passes: 46 tests)
- [x] Add-on documentation: install, configure Wasabi keys, room setup
- [x] Hub Mode end-to-end test: PWA detects HA server, switches to Hub Mode (verified against a local daemon with tools/e2e/hub-mode.mjs; not yet on Home Assistant hardware)
- [ ] Hub Mode test: Wasabi photo upload via pre-signed PUT, GET to render on second device
- [x] Hub Mode test: queued message delivered to device that was offline (server-level, cortex/tests/protocol.test.mjs; device test still to do)

### Phase 1 exit criteria

- [ ] PWA works fully offline in P2P Mode
- [ ] Magic Link handshake connects two devices and syncs a message
- [ ] Hub Mode detected and used on the HA add-on, with Wasabi upload working
- [ ] Licence audit passes in CI (web, mesh, cortex)

---

## Phase 2 — tpt-chat (The Living Room)

- [x] Yjs schema for `chat`: `room_general`, `room_parents`, `room_kids` (one flat append-only log, not per-room arrays: ADR 0018)
- [x] Message model: id, author key, timestamp, body, reply-to, reaction map
- [x] Room UI: #general, #parents, #kids with unread counts (unread counts stored per device; not yet checked on a device)
- [x] Message composer with offline queueing and `synced` indicator (writes are kept locally and sent when a link is up; the header shows Synced, Sending N, Offline, or the number of paired devices)
- [x] Lightweight emoji reactions (per message, aggregated)
- [x] Threads: side panel for replies, so the main feed stays clean
- [x] DM design: key agreement between two device keypairs (X25519 via MIT-only crate), per-DM symmetric key (ADR 0017)
- [x] DM encryption: E2EE payload stored as `dm_<a>_<b>` in Yjs; decryption on receiving device
- [x] DM UI: 1-on-1 conversations list (contacts appear once they have written to you; or start one by pasting their device key)
- [x] Hub Mode: messages routed through tpt-cortex queue (ack and delete) (`cortex/tests/chat-sync.test.mjs`)
- [x] P2P Mode: messages synced over full-mesh data channel (tested with a fake channel pair; not yet run over real WebRTC on two devices)
- [x] Test: message sent offline merges correctly after reconnect
- [x] Test: concurrent messages from two devices both appear, ordered deterministically
- [x] Test: DM ciphertext opaque to a third device in the room

---

## Phase 3 — tpt-lists (The Fridge)

- [x] Yjs schema for `lists`: named lists with Yjs Array `items` (ordering by a `pos` field, not array index: ADR 0019)
- [x] Smart categorisation: Dairy, Produce, etc. (rule table, editable by user, shared in the document)
- [x] List UI: add, edit, reorder, delete items
- [ ] Live cursors: show other family members' presence and checking off in real time
- [x] Presence broadcast over the mesh (own ephemeral frame, not the Yjs awareness protocol; ADR 0024; tested with fake channels and the hub, not yet over real WebRTC)
- [x] Check-off conflict test: two devices tick the same item simultaneously, CRDT converges
- [x] Templates: "Weekly Groceries" template
- [x] Weekly reset scheduler (every Sunday), per-device time zone aware (runs while the app is open, hourly; no background job)
- [x] Chore tracking: assign, complete, history
- [x] Quick notes list type
- [x] Hub Mode: real-time sync through tpt-cortex relay (integration test in cortex/tests/chat-sync.test.mjs)
- [x] P2P Mode: real-time sync on the mesh (fake-channel tests; not yet run over real WebRTC on two devices)
- [x] Cross-app hook: "Buy Milk" phrase in chat suggests adding to Groceries (cross-app reactivity)

---

## Phase 4 — tpt-calendar (The Schedule)

- [x] Yjs schema for `calendar.events` with per-event object and last-writer metadata (stored as `calEvents`, with a revision log: ADR 0020)
- [x] Event model: title, start, end, assignee(s), location (optional), recurrence (daily and weekly; DST stepping deferred, ADR 0020)
- [x] Colour-coding per family member (palette must pass contrast checks: test enforces 4.5:1)
- [x] Week, day, and agenda views
- [x] Create, edit, and delete events; conflict display when two edits collide (both versions shown, choose one)
- [x] Reminders in Hub Mode: Web Push API via tpt-cortex (daemon and app code tested; delivery through real push services not verified)
- [x] Reminders in P2P Mode: local notifications while app runs; iOS limits in ADR 0023
- [x] Event queue in tpt-cortex so no one misses an update while the phone is off (Hub Mode) (the generic signal queue carries calendar updates; no calendar-specific test)
- [ ] Optional location context: "Pick up kids @ School" prompts for location share at event start
- [ ] Location share is opt-in per event, with explicit consent prompt
- [x] Cross-app hook: chat messages can create calendar events (optional suggestion) ("Pick up kids at 3pm" offers a one-hour event on the day sent; am/pm or a 24-hour hour is required; `eventFromPhrase` tested; not clicked through in a browser)

---

## Phase 5 — tpt-album (The Gallery)

- [x] Yjs schema for album metadata: photo id, timestamp, thumbnail ref, storage key, album ids, favourites, comments (ADR 0022; `web/src/lib/album/doc.js`)
- [x] Timeline view: chronological feed with lazy loading
- [x] Comments on specific photos (thread attached to photo id)
- [x] Favourites and curated albums
- [ ] Hub Mode: photo select, compress, pre-signed PUT to Wasabi, broadcast key over mesh
- [ ] Hub Mode: GET pre-signed URL on demand for full-res; thumbnails synced as metadata
- [x] P2P Mode: compress to WebP (max 500 KB), store Blob in IndexedDB
- [ ] P2P Mode: chunked Blob transfer over the WebRTC data channel with resume
- [x] P2P Mode: storage usage warnings with per-device quota view (Settings shows this device's photo count and size against the browser quota, and persistence; `StorageUsage.jsx`, `lib/db/usage.js`)
- [ ] Video support: scope decision (Hub Mode only, or P2P with size limit)
- [ ] Test: photo taken offline on A reaches B when they reconnect (P2P Mode)
- [ ] Test: Wasabi photo renders on second device via tpt-cortex GET URL (Hub Mode)

---

## Phase 6 — tpt-vault (The Safe)

- [x] Argon2 KDF: pick MIT-only implementation (Rust/Wasm or JS); record in ADR (RustCrypto argon2 in mesh wasm, ADR 0021)
- [x] Family passphrase setup flow with strength meter and warning that there is no recovery (strength is a hint, no dictionary check)
- [x] Derive vault key from passphrase + salt; store only salt and verifier (the wrapped vault key is the verifier; ADR 0021)
- [x] E2EE encryption of vault payload (authenticated cipher, MIT-only crate) before it touches Yjs
- [x] Key distribution: vault key shared to admitted devices via their keypairs (X25519 wrap; removing a device needs a re-key, not built)
- [x] Vault schema: `vault.encrypted_payload` with per-entry sub-records (stored as sealed entries in `vaultItems`, random ids; ADR 0021)
- [x] Wi-Fi passwords and guest QR codes (generate QR client-side; qrcode-generator, MIT, pinned)
- [x] Emergency contacts and medical info (blood type, allergies, insurance policy numbers)
- [ ] Family recipes and documents: encrypted PDF/image storage (Hub Mode to Wasabi, P2P to IndexedDB)
- [x] Auto-lock timeout and re-prompt for passphrase (5 min idle; relock needs the passphrase)
- [x] Re-key flow: a device holding the decrypted vault can change the passphrase (vault key itself is not rotated)
- [ ] Security review of key handling, zeroisation, and side channels
- [x] Test: tpt-cortex (and any relay) sees only ciphertext (checks the encoded document; no hub-level test yet)
- [x] Test: wrong passphrase fails without leaking which field is wrong

---

## Phase 7 — Hardening, Synology & Release

- [ ] Synology NAS Docker package for tpt-cortex (same image family, Synology manifest)
- [x] Automatic reconnect and mode re-detection when the server comes back (jittered backoff in the hub transport; P2P devices re-check every 30 s; not tested on a phone)
- [x] Graceful degradation tests: server killed mid-session, app drops to P2P without data loss (cortex/tests/degrade.test.mjs covers restart with rooms kept; the app's P2P fallback is not device-tested)
- [ ] Storage eviction recovery and export/import backup of IndexedDB state
- [ ] Accessibility pass (WCAG 2.1 AA) across all five apps
- [ ] Performance budget: first render, sync latency, photo compression time on mid-range Android
- [ ] Security review of mesh, cortex, and vault
- [x] Full dependency licence audit and SBOM export for web, mesh, and cortex (run locally: `tools/licence-audit.mjs` OK on 20 npm packages; `cargo deny check licenses` OK; `tools/sbom.mjs` wrote 240 components (69 npm, 171 cargo). CI run still to confirm)
- [x] Release documentation: user guide (Hub Mode, P2P Mode), admin guide (HA and Synology; Synology marked untested)
- [ ] Tag v0.2.0 release with MIT OR Apache-2.0 licence files

---

## Cross-cutting (ongoing across all phases)

- [ ] Keep `docs/dependency-policy.md` and `deny.toml` up to date on every new dependency
- [ ] Test matrix maintained: Android Chrome, iOS Safari, desktop browsers
- [ ] Record each architecture decision as an ADR in `docs/adr/`
- [ ] Privacy review: no third-party analytics or telemetry
