# ADR 0017: Direct-message encryption

Status: Accepted.

## Context

Family members can send private messages to one another. Chat history is replicated to every
paired device through the shared Yjs document, and in Hub Mode it passes through tpt-cortex
(which stores queued mail in SQLite). A direct message must therefore stay unreadable to the
daemon, to the storage, and to any device that is not one of the two parties.

## Decision

A DM body is sealed on the sending device, and the ciphertext is what goes into the Yjs
document. Plaintext never enters the document, the daemon, or local storage.

The construction, implemented in `mesh/core/src/dm.rs` and exposed to JavaScript through
`mesh/core/src/wasm.rs` (`publicFromPrivate`, `dmSeal`, `dmOpen`):

- **Keys.** Each device has one X25519 keypair (x25519-dalek 3, `static_secrets`). The
  public key is the device id. The same keypair is the Noise static key used for pairing.
- **Shared secret.** X25519 Diffie-Hellman between the two devices. A low-order peer point is
  rejected with `was_contributory()`.
- **Key derivation.** HKDF-SHA256 (hkdf 0.13, sha2 0.11). The info string is
  `"tpt-family-hub dm v1"` followed by the two public keys in sorted order, so both sides derive
  the same key.
- **Cipher.** ChaCha20-Poly1305 (chacha20poly1305 0.11).
- **Nonce.** 12 random bytes per message, from the OS (getrandom 0.4).
- **Associated data.** The conversation key name (`dm_<a>_<b>`, see ADR 0018). A message moved
  into another conversation fails to open.
- **Format.** `nonce || ciphertext || tag`, base64 encoded, stored as the message body.
- **Failure.** `dmOpen` returns one generic error on any mismatch. The web app shows a locked
  placeholder rather than the error.

## Consequences

- The Yjs document, the daemon queue and the IndexedDB log hold only ciphertext for DMs.
  `web/test/chat-dm.test.js` checks that the encoded document does not contain the plaintext.
- There is no forward secrecy. The keys are static, so a stolen device key exposes past DMs.
  For a family app with devices kept in the house, this is accepted. Ratcheting is a later
  change if needed.
- Losing a device loses the private key, and so the DMs it could open. Room chat is unaffected.
- A group chat has no DM key. Rooms are plaintext to every paired device, and that is the
  intended trust boundary: family members, on family devices.
- Nothing about this construction uses a daemon-held key, so the daemon cannot read DMs even
  if it is compromised.
- Tests: 9 Rust unit tests in `dm.rs`; JavaScript tests in `web/test/chat-dm.test.js` cover a
  round trip through the real wasm module, a third party failing to open, a message moved
  into another conversation failing, tampering failing, and ciphertext in the encoded document.

## Update: associated data binds the message (security review)

The associated data is now `room|author|id` (`messageAad` in `web/src/lib/chat/dm.js`), not the room alone. A ciphertext copied into another message, or claimed by another author, no longer opens. Before this change, any paired device could replay a DM as a new message from the other party. Tests: `chat-dm.test.js`, the replay and re-attribution cases.
