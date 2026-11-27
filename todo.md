# tpt-family-hub v0.2 — Project Todo

Owner: TPT Solutions
Outbound licence: MIT OR Apache-2.0 (our own code)
Inbound deps: MIT, BSD-2/3, Zlib, ISC, Unlicense, CC0 only. Apache-2.0-only deps are forbidden. Dual MIT/Apache crates are allowed only when resolved to the MIT clause.

Decisions locked in:
- PWA served both by tpt-cortex on the LAN and from a public static host
- tpt-cortex in Rust; Home Assistant add-on ships first, Synology later
- Frontend: Svelte (MIT)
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

- [ ] Create monorepo layout: `web/`, `mesh/`, `cortex/`, `tools/`, `docs/`
- [ ] Add root `LICENSE-MIT` and `LICENSE-APACHE` with TPT Solutions copyright
- [ ] Add dual-licence headers and `Cargo.toml` / `package.json` licence fields (`MIT OR Apache-2.0`)
- [ ] Add `.gitignore`, editor config, and `README.md` (project overview, both modes)
- [ ] Initialise git repository and first commit
- [ ] Write `tools/` licence audit script (npm side: `license-checker` or equivalent, MIT-compatible allow-list)
- [ ] Add `deny.toml` for cargo-deny: allow-list = MIT, BSD-2, BSD-3, Zlib, ISC, Unlicense, CC0; deny = Apache-2.0-only, GPL, AGPL, MPL, proprietary
- [ ] Add MIT-resolution config for dual-licensed crates (`default-features = false`, MIT-only feature flags)
- [ ] Wire licence audit into CI (fail build on forbidden licence)
- [ ] Add `docs/dependency-policy.md` recording the allow-list and resolution rules
- [ ] Add `docs/adr/` folder with first ADRs: architecture, mode detection, identity model

---

## Phase 1 — Core Shell, Local State, Mesh & Hub Foundations (Weeks 1-4)

### Milestone 1 — Core PWA Shell & Local State (Week 1)

- [ ] Scaffold Svelte project in `web/` (Vite, TypeScript)
- [ ] Add licence linting to the web build (npm audit + allow-list check)
- [ ] Implement zero-dependency IndexedDB wrapper (`web/src/lib/db/`): open, transactions, get/put/delete, cursor, blob storage
- [ ] Unit tests for IndexedDB wrapper (fake-indexeddb is dev-only; confirm MIT/ISC licence)
- [ ] Storage-quota and eviction detection (iOS Safari specific), with warning surface
- [ ] Persist a placeholder Yjs document through the wrapper (update log, snapshot compaction)
- [ ] Environment detection module: probe `ws://localhost:9911` and LAN host (configurable), timeout, result store
- [ ] Mode-aware boot: Hub Mode vs P2P Mode, with a manual override toggle for testing
- [ ] Basic app shell UI: bottom tab bar (Chat, Lists, Calendar, Album, Vault) with side drawer fallback
- [ ] Mode indicator in UI (Hub / P2P)
- [ ] Service worker and web app manifest (installable on Android, iOS, desktop)
- [ ] Offline test: app loads and runs with network disabled

### Milestone 2 — tpt-family-mesh Wasm & Magic Link (Weeks 2-3)

- [ ] Scaffold `mesh/` Rust crate (`tpt-family-mesh-core`) targeting `wasm32-unknown-unknown`
- [ ] Select Noise XX implementation with MIT-only resolution; document choice in ADR
- [ ] Implement Noise XX handshake in `tpt-family-mesh-core` (or MIT-licensed vendored equivalent)
- [ ] Implement WebRTC SDP/ICE framing in the mesh core
- [ ] Build wasm-bindgen bindings and npm package for the PWA
- [ ] Compress and URL-safe Base64-encode SDP offers and answers (define compression format and max URL length)
- [ ] Magic Link encode: `https://hub.tpt/#join=...` with offer
- [ ] Magic Link decode and reply-URL generation (answer)
- [ ] Copy-to-clipboard and native share sheet UX (SMS / WhatsApp)
- [ ] Peer connection state machine: offering, answering, connected, failed, retry
- [ ] Full-mesh topology: connect every device to every other device, with duplicate-link handling
- [ ] Delayed sync: store `synced: false` messages locally; delta sync on reconnect
- [ ] Verify pure P2P delayed sync: send message, kill app, reconnect via Magic Link, confirm delivery
- [ ] Verify across Android Chrome, iOS Safari, and desktop
- [ ] Test on mobile carrier NAT (no TURN available in P2P mode; document expected failures)

### Milestone 3 — tpt-cortex Home Assistant Add-on (Week 4)

- [ ] Scaffold `cortex/` Rust daemon (async runtime and HTTP/WebSocket server, MIT or MIT-resolved deps only)
- [ ] Implement minimal S3 SigV4 pre-signing using `ring` (ISC/MIT) for HMAC-SHA256; no `aws-sdk-rust`
- [ ] Pre-signed PUT and GET URL minting with expiry limits
- [ ] Wasabi credential isolation: keys read from add-on config and never sent to the PWA
- [ ] WebSocket signaling endpoint (SDP/ICE relay between devices in a room)
- [ ] 6-digit room code: create, join, expiry, rate limiting on join attempts
- [ ] Message queue (SQLite) for offline delayed sync: store, pull-on-connect, delete on ack
- [ ] Serve the PWA static build from the daemon (LAN copy)
- [ ] TURN relay for strict mobile NATs (scope decision: embed MIT TURN implementation or defer)
- [ ] Create `config.json` for the Home Assistant add-on
- [ ] Create Dockerfile for the add-on (multi-arch: amd64, aarch64)
- [ ] Add-on documentation: install, configure Wasabi keys, room setup
- [ ] Hub Mode end-to-end test: PWA detects HA server, switches to Hub Mode
- [ ] Hub Mode test: Wasabi photo upload via pre-signed PUT, GET to render on second device
- [ ] Hub Mode test: queued message delivered to device that was offline

### Phase 1 exit criteria

- [ ] PWA works fully offline in P2P Mode
- [ ] Magic Link handshake connects two devices and syncs a message
- [ ] Hub Mode detected and used on the HA add-on, with Wasabi upload working
- [ ] Licence audit passes in CI (web, mesh, cortex)

---

## Phase 2 — tpt-chat (The Living Room)

- [ ] Yjs schema for `chat`: `room_general`, `room_parents`, `room_kids` (append-only message log)
- [ ] Message model: id, author key, timestamp, body, reply-to, reaction map
- [ ] Room UI: #general, #parents, #kids with unread counts
- [ ] Message composer with offline queueing and `synced` indicator
- [ ] Lightweight emoji reactions (per message, aggregated)
- [ ] Threads: side panel for replies, so the main feed stays clean
- [ ] DM design: key agreement between two device keypairs (X25519 via MIT-only crate), per-DM symmetric key
- [ ] DM encryption: E2EE payload stored as `dm_<a>_<b>` in Yjs; decryption on receiving device
- [ ] DM UI: 1-on-1 conversations list
- [ ] Hub Mode: messages routed through tpt-cortex queue (ack and delete)
- [ ] P2P Mode: messages synced over full-mesh data channel
- [ ] Test: message sent offline merges correctly after reconnect
- [ ] Test: concurrent messages from two devices both appear, ordered deterministically
- [ ] Test: DM ciphertext opaque to a third device in the room

---

## Phase 3 — tpt-lists (The Fridge)

- [ ] Yjs schema for `lists`: named lists with Yjs Array `items`
- [ ] Smart categorisation: Dairy, Produce, etc. (rule table, editable by user)
- [ ] List UI: add, edit, reorder, delete items
- [ ] Live cursors: show other family members' presence and checking off in real time
- [ ] Presence broadcast over the mesh (Yjs awareness protocol or equivalent MIT implementation)
- [ ] Check-off conflict test: two devices tick the same item simultaneously, CRDT converges
- [ ] Templates: "Weekly Groceries" template
- [ ] Weekly reset scheduler (every Sunday), per-device time zone aware
- [ ] Chore tracking: assign, complete, history
- [ ] Quick notes list type
- [ ] Hub Mode: real-time sync through tpt-cortex relay
- [ ] P2P Mode: real-time sync on the mesh
- [ ] Cross-app hook: "Buy Milk" phrase in chat suggests adding to Groceries (cross-app reactivity)

---

## Phase 4 — tpt-calendar (The Schedule)

- [ ] Yjs schema for `calendar.events` with per-event object and last-writer metadata
- [ ] Event model: title, start, end, assignee(s), location (optional), recurrence
- [ ] Colour-coding per family member (palette must pass contrast checks)
- [ ] Week, day, and agenda views
- [ ] Create, edit, and delete events; conflict display when two edits collide
- [ ] Reminders in Hub Mode: Web Push API via tpt-cortex
- [ ] Reminders in P2P Mode: local notifications while app runs; document iOS limits
- [ ] Event queue in tpt-cortex so no one misses an update while the phone is off (Hub Mode)
- [ ] Optional location context: "Pick up kids @ School" prompts for location share at event start
- [ ] Location share is opt-in per event, with explicit consent prompt
- [ ] Cross-app hook: chat messages can create calendar events (optional suggestion)

---

## Phase 5 — tpt-album (The Gallery)

- [ ] Yjs schema for album metadata: photo id, timestamp, thumbnail ref, storage key, album ids, favourites, comments
- [ ] Timeline view: chronological feed with lazy loading
- [ ] Comments on specific photos (thread attached to photo id)
- [ ] Favourites and curated albums
- [ ] Hub Mode: photo select, compress, pre-signed PUT to Wasabi, broadcast key over mesh
- [ ] Hub Mode: GET pre-signed URL on demand for full-res; thumbnails synced as metadata
- [ ] P2P Mode: compress to WebP (max 500 KB), store Blob in IndexedDB
- [ ] P2P Mode: chunked Blob transfer over the WebRTC data channel with resume
- [ ] P2P Mode: storage usage warnings with per-device quota view
- [ ] Video support: scope decision (Hub Mode only, or P2P with size limit)
- [ ] Test: photo taken offline on A reaches B when they reconnect (P2P Mode)
- [ ] Test: Wasabi photo renders on second device via tpt-cortex GET URL (Hub Mode)

---

## Phase 6 — tpt-vault (The Safe)

- [ ] Argon2 KDF: pick MIT-only implementation (Rust/Wasm or JS); record in ADR
- [ ] Family passphrase setup flow with strength meter and warning that there is no recovery
- [ ] Derive vault key from passphrase + salt; store only salt and verifier
- [ ] E2EE encryption of vault payload (authenticated cipher, MIT-only crate) before it touches Yjs
- [ ] Key distribution: vault key shared to admitted devices via their keypairs (X25519 wrap)
- [ ] Vault schema: `vault.encrypted_payload` with per-entry sub-records
- [ ] Wi-Fi passwords and guest QR codes (generate QR client-side; verify the QR library's licence)
- [ ] Emergency contacts and medical info (blood type, allergies, insurance policy numbers)
- [ ] Family recipes and documents: encrypted PDF/image storage (Hub Mode to Wasabi, P2P to IndexedDB)
- [ ] Auto-lock timeout and re-prompt for passphrase
- [ ] Re-key flow: a device holding the decrypted vault can change the passphrase
- [ ] Security review of key handling, zeroisation, and side channels
- [ ] Test: tpt-cortex (and any relay) sees only ciphertext
- [ ] Test: wrong passphrase fails without leaking which field is wrong

---

## Phase 7 — Hardening, Synology & Release

- [ ] Synology NAS Docker package for tpt-cortex (same image family, Synology manifest)
- [ ] Automatic reconnect and mode re-detection when the server comes back
- [ ] Graceful degradation tests: server killed mid-session, app drops to P2P without data loss
- [ ] Storage eviction recovery and export/import backup of IndexedDB state
- [ ] Accessibility pass (WCAG 2.1 AA) across all five apps
- [ ] Performance budget: first render, sync latency, photo compression time on mid-range Android
- [ ] Security review of mesh, cortex, and vault
- [ ] Full dependency licence audit and SBOM export for web, mesh, and cortex
- [ ] Release documentation: user guide (Hub Mode, P2P Mode), admin guide (HA and Synology)
- [ ] Tag v0.2.0 release with MIT OR Apache-2.0 licence files

---

## Cross-cutting (ongoing across all phases)

- [ ] Keep `docs/dependency-policy.md` and `deny.toml` up to date on every new dependency
- [ ] Test matrix maintained: Android Chrome, iOS Safari, desktop browsers
- [ ] Record each architecture decision as an ADR in `docs/adr/`
- [ ] Privacy review: no third-party analytics or telemetry
