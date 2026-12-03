# Architecture Decision Records

Each ADR records one decision: context, decision, and consequences. Files are
numbered and never renumbered. A superseded ADR gets a status change, not a
deletion.

| ADR | Title | Status |
|-----|-------|--------|
| [0001](0001-architecture.md) | Dual-mode architecture | Accepted |
| [0002](0002-mode-detection.md) | Mode detection (Hub vs P2P) | Accepted |
| [0003](0003-identity-model.md) | Identity model: device keypairs and room codes | Accepted |
| [0004](0004-javascript-not-typescript.md) | Plain JavaScript with JSDoc, not TypeScript | Accepted |
| [0005](0005-test-runner-node-test.md) | Test runner: `node:test`, not Vitest | Accepted |
| [0006](0006-vite-6-pin.md) | Vite pinned to 6.x | Accepted |
| [0007](0007-noise-xx-snow.md) | Noise XX via `snow` with the MIT resolution | Accepted |
| [0008](0008-svelte-transitive-apache.md) | Svelte transitive Apache-2.0 packages | Superseded by 0015 |
| [0009](0009-s3-presign-without-ring.md) | S3 SigV4 pre-signing on RustCrypto, not `ring` | Accepted |
| [0010](0010-indexeddb-test-double.md) | IndexedDB tests use an in-house fake | Accepted |
| [0011](0011-magic-link-format.md) | Magic Link format and 1800-character limit | Accepted |
| [0012](0012-hub-signalling-and-rooms.md) | Hub signalling, delayed-sync queue, and room codes | Accepted |
| [0013](0013-open-licence-decisions.md) | Rust licence decisions (sync_wrapper, ryu, unicode-ident) | Resolved |
| [0015](0015-preact-replaces-svelte.md) | Preact replaces Svelte | Accepted |
| [0016](0016-hyper-replaces-axum.md) | hyper and tokio-tungstenite replace axum | Accepted |
| [0014](0014-turn-deferred.md) | TURN relay deferred | Accepted |
| [0017](0017-dm-encryption.md) | Direct-message encryption (X25519, HKDF, ChaCha20-Poly1305) | Accepted |
| [0018](0018-chat-log-schema.md) | Chat log schema: one flat log, not per-room arrays | Accepted |
| [0019](0019-lists-schema.md) | Lists schema: position field ordering, weekly resets | Accepted |
| [0020](0020-calendar-schema.md) | Calendar schema: revision heads for edit conflicts | Accepted |
| [0021](0021-vault-keys.md) | Family vault keys (Argon2id, sealed device keys) | Accepted |
| [0022](0022-album-storage.md) | Album storage, compression, and transfer | Accepted |
| [0023](0023-reminders-web-push.md) | Reminders through Web Push and local notifications | Accepted |
| [0024](0024-presence-backup-reliability.md) | Presence, reconnect, backup, and degradation | Accepted |
| [0025](0025-room-persistence.md) | Room persistence in the daemon (SQLite) | Accepted |
| [0026](0026-delta-sync.md) | Delta sync on reconnect (state vectors) | Accepted |
| [0027](0027-vault-documents.md) | Family documents in the vault (sealed bytes, no plaintext index) | Accepted |
| [0028](0028-location-share.md) | Calendar location sharing (opt-in, direct only, expires) | Accepted |
| [0029](0029-presign-authorisation.md) | Presign authorisation by room-code proof | Accepted |
