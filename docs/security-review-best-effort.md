# Best-effort security review (mesh, cortex, vault)

Status: best-effort, read-only code review. **Not a sign-off.** A person still needs to review key handling, zeroisation and side channels (todo items under Phase 6 and Phase 7).

Method: an automated read of the code paths below, with the claims checked by reading the source. Nothing was run or exploited.

## Findings

| # | Severity | Location | Issue |
|---|----------|----------|-------|
| 1 | Medium | `cortex/src/server.rs:475`, `web/src/lib/album/storage.js` | The presign request carries the room code in the URL (`room=<code>`), and the server uses it as the HMAC key. Anyone who sees one URL (proxy access log, network capture on plain HTTP) learns the code and can mint proofs for any device, method and key until the room expires. This undermines the replay-window claim in ADR 0029. |
| 2 | Medium | `web/src/components/DocumentsPanel.jsx:63-85`, `web/src/lib/vault/vault.js:39-41`, `mesh/core/src/vault.rs:89` | `add()` captures the vault key and awaits the file read and upload before sealing. `lock()` zeroes that same buffer, and `vaultSeal` accepts an all-zero key. A lock during a slow upload can seal the entry under zeros, so the family cannot open it. Fix: reject all-zero keys and re-read the key at point of use. |
| 3 | Medium | `web/src/components/VaultView.jsx:82-89`, `web/src/lib/vault/vault.js:105` | An admitted device re-unlocks with its device key whenever VaultView mounts, so auto-lock and "Lock now" do not require the passphrase on that device. ADR 0021 body says relock always requires the passphrase. The device private key is unencrypted in IndexedDB. |
| 4 | Medium | `cortex/src/server.rs:322-331, 370` | Room creation has no rate limit or cap, and queued messages have no per-room or per-device quota. A client can fill the queue (256 KB frames, 7-day retention) and grow the SQLite file until the disk fills. |
| 5 | Medium | `cortex/src/rooms.rs:110, 130-134` | Membership expires with the 24-hour join window. After that, signalling, presign and queued delivery stop for members. This conflicts with the "long-lived shared secret" description. Membership probably needs its own lifetime. |
| 6 | Low/Medium | `cortex/src/server.rs:141, 172-177`, `cortex/src/rooms.rs:172` | The rate-limit key is the client IP with no forwarded-header handling. Behind a TLS proxy, all users share one bucket, so five failures lock out the family for 10 minutes. Without a proxy, an IPv6 client can rotate addresses within a /64 to brute-force the 6-digit code during the 24-hour window. |
| 7 | Low | `web/src/lib/vault/vault.js:35` | The passphrase strength score never reaches 3 at 12 to 15 characters, so the effective minimum is 16, while the UI says 12. `aaaaaaaaaaaaaaaaA` is accepted. |
| 8 | Low | `web/src/components/VaultView.jsx:44-69`, `web/src/lib/vault/vault.js:50` | The "vault exists" check is local only. A device that has not synced the header can run setup again, and last-writer-wins orphans entries sealed under the first key. Integrity and availability, not confidentiality. |
| 9 | Low | `web/src/lib/sync/presence.js:18`, `hub-transport.js:186-192` | Presence frames (name, current view, list item text) reach the hub in plaintext. The hub learns when someone is on the Vault tab. The ciphertext-only claim covers vault and DM payloads, so this does not break it. |
| 10 | Low | `web/src/lib/vault/vault.js:63-75, 105-117` | Passphrase bytes and the key after a failed check-value test are not wiped. The Wi-Fi QR state persists across lock and unlock. |

## Checked and found sound (by reading)

- The presign HMAC uses a constant-time comparison, the timestamp skew is enforced, and failures count against the client. Keys containing newlines are refused.
- Presign expiry is capped at 3600 s. The S3 config's Debug output redacts the secret, and presign responses contain only the URL and expiry.
- WebSocket signalling is membership-gated. `from` comes from the session, so a non-member cannot receive or inject frames.
- Queue ack is scoped to room and recipient. Frames are capped at 256 KB. Static file serving rejects `..` and absolute paths.
- Room codes come from the OS RNG with rejection sampling. Failed joins are rate limited.
- Wrong-passphrase, bad-salt and damaged-header failures all return the same `UNLOCK_FAILED` message. Argon2id parameters match ADR 0021.
- Seal and open use ChaCha20-Poly1305 with a random 96-bit nonce, and the AAD binds the entry id or room/author/id. The device-key admission check value blocks vault-key substitution.
- No vault keys or plaintext reach localStorage, console output or URLs. Yjs holds only sealed vault records.

## Not reviewed in depth

`cortex/src/push*.rs`, the Noise handshake code, and the magic-link code.

## Suggested order

1. Finding 1 (move the room code out of the URL, for example into an `Authorization` header or a signed body). This changes the presign protocol, so the client and server must change together.
2. Findings 2 and 3, which concern the vault lock guarantees.
3. Findings 4 and 5, which concern cortex resource limits and membership lifetime.
4. Findings 6 to 10.
