# ADR 0021: Family vault keys

Status: Accepted.

## Context

The vault holds Wi-Fi passwords, emergency contacts, medical notes and similar private records.
Everything is stored in the shared Yjs document, so it reaches the hub and every paired device.
The hub (tpt-cortex) must see only ciphertext, and a device that is not a family member must
learn nothing. There is no recovery path: losing the passphrase loses the vault, and the setup
screen says so.

## Decision

**Keys.**

- A **passphrase** is stretched with **Argon2id** (RustCrypto `argon2` 0.5, MIT OR Apache-2.0,
  resolved to MIT) into a 32-byte key-encryption key, K. The parameters are fixed: 19 MiB memory,
  2 passes, 1 lane (the OWASP minimum). Every device derives the same K from the same passphrase
  and salt.
- A random 32-byte **vault key**, VK, encrypts the entries. VK is wrapped under K with
  ChaCha20-Poly1305. The salt and the wrapped VK are the **header**, stored in the document.
- The header is the verifier. Unwrapping it with K succeeds only for the right passphrase, so no
  separate verifier value is stored.

**Admitting a device.** A device that holds VK seals VK to the new device's X25519 public key,
using the DM construction from ADR 0017 with the associated data `vault-key`. The sealed copy is
stored in `vaultDevices`, keyed by the new device's id, together with the id of the device that
sealed it. The new device opens its copy with its own private key.

**Unlocking.**

- By passphrase: derive K, unwrap the header. This always works and is the only way after a lock.
- By device key: a device that has a `vaultDevices` entry can open it with its private key. This
  is used at cold start, so an admitted device does not ask for the passphrase on every reload.
- **Auto-lock** clears VK from memory after a set idle time. Relocking always requires the
  passphrase, so the device-key route cannot bypass the lock.

**Entries.** Each entry is JSON, sealed under VK with its id as associated data, so an entry
cannot be moved to another id. The entry type (Wi-Fi, emergency, medical) is inside the
ciphertext, so the hub cannot see what kind of record it holds. Stored as `vaultItems`:
id -> sealed bytes. Entry ids are random UUIDs and must stay that way: the id is the map key in
plaintext, so a descriptive id such as `wifi:home` would reveal the record type.

**Errors.** A wrong passphrase, a damaged header, and a damaged entry each give the same message.
No error says which part failed.

**Re-key.** A device holding VK changes the passphrase: it derives a new K from a new salt and
rewraps VK. Entries are not touched, since VK is unchanged.

**Zeroisation.** Keys are held in JavaScript `Uint8Array`s, which are overwritten with zeros on
lock. That is best effort: the JavaScript engine can keep copies, and the browser can page memory
out. This is a known limit, and the security review item in the plan covers it.

## Consequences

- The hub and any relay see the header (a salt and a wrapped key, both useless without the
  passphrase) and sealed entries. Test: `web/test/vault.test.js` checks that the encoded document
  contains no plaintext.
- A device that is removed from the family keeps the VK it already has. Removing a device needs a
  re-key, which means a new VK and resealing every entry. That operation is deferred; the todo
  item for admission does not include removal.
- Argon2id at 19 MiB takes a noticeable moment on a low-end phone. Setup and unlock show progress.
- Passphrase strength: at least 12 characters, and the meter counts character variety. There is no
  dictionary check, so the meter is a hint, not a guarantee.
- QR generation for guest Wi-Fi uses `qrcode-generator` 2.0.4 (MIT, pinned exactly; see the dependency
  policy). Not done here: recipe and document storage (blob storage in Hub and P2P modes), and the full
  security review.

## Security review (independent read of the code, then fixes)

A read-only review of the vault, DM and daemon code found the following. Each was checked against the code path.

Fixed:
- **Vault key substitution through the device list.** A paired device could seal its own key to another device's id. The receiving device now verifies the key against a check value in the header (the vault key sealed over a fixed plaintext). A substituted key is refused. Test: `a vault key substituted through the device list is refused`.
- **Passphrase gate.** The bar is raised to a strength score of 3, so `password1234` is refused. The header is copied to every device, so offline guessing is the realistic attack.
- **Passphrase change wording.** The notice now states that the vault key did not change and that the change revokes nobody.
- **`VaultSession.open` with the same key** no longer wipes the key it is holding.

Accepted, documented, and not changed:
- **Device-key unlock without the passphrase** is the design above. The device's private key is stored unencrypted in IndexedDB, so anyone with an unlocked device can read the vault. The lock timer relocks the UI only until the view remounts. A stronger option (wrapping the device key with a PIN or the OS keystore) needs a decision.
- **Passphrase change does not rotate the vault key.** Devices already holding the key keep it. Revocation needs a new vault key and resealing every entry; that is not built.
- **Entry and header rollback.** An old sealed value for the same id can be substituted and deletes are not detectable. Entry ids are visible in the document.
- **Key material is not zeroised in Rust or in JavaScript strings.** Clearing is best effort, as stated above.
