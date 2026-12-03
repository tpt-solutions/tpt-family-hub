//! Family vault key handling (docs/adr/0021-vault-keys.md).
//!
//! A passphrase is stretched with Argon2id into a key-encryption key. That key wraps a random
//! 32-byte vault key. Vault entries are sealed with the vault key, with the entry id as
//! associated data, so an entry cannot be moved to another id.
//!
//! Sealed format: `nonce (12 bytes) || ciphertext || tag (16 bytes)`, as in `dm.rs`.
//!
//! Licences: argon2 (MIT OR Apache-2.0, resolved to MIT), chacha20poly1305 (same). The OS RNG
//! supplies salts, keys and nonces through getrandom.

use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{ChaCha20Poly1305, Nonce};

pub const KEY_LEN: usize = 32;
pub const SALT_LEN: usize = 16;
pub const NONCE_LEN: usize = 12;
pub const TAG_LEN: usize = 16;

/// OWASP's minimum Argon2id setting: 19 MiB memory, 2 passes, 1 lane. Fixed in the ADR so every
/// device derives the same key from the same passphrase and salt.
pub const KDF_MEMORY_KIB: u32 = 19_456;
pub const KDF_PASSES: u32 = 2;
pub const KDF_LANES: u32 = 1;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VaultError {
    Kdf(String),
    BadKeyLength(usize),
    BadSaltLength(usize),
    /// Wrong key, wrong entry id, or damaged data. One error for all three, so nothing leaks.
    OpenFailed,
    Rng,
}

impl std::fmt::Display for VaultError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            VaultError::Kdf(e) => write!(f, "key derivation failed: {e}"),
            VaultError::BadKeyLength(n) => write!(f, "key must be 32 bytes, got {n}"),
            VaultError::BadSaltLength(n) => write!(f, "salt must be 16 bytes, got {n}"),
            VaultError::OpenFailed => write!(f, "could not decrypt: the passphrase or the data is wrong"),
            VaultError::Rng => write!(f, "random source unavailable"),
        }
    }
}

impl std::error::Error for VaultError {}

/// A fresh random salt for a new passphrase.
pub fn random_salt() -> Result<Vec<u8>, VaultError> {
    let mut salt = [0u8; SALT_LEN];
    getrandom::fill(&mut salt).map_err(|_| VaultError::Rng)?;
    Ok(salt.to_vec())
}

/// A fresh random vault key.
pub fn random_key() -> Result<Vec<u8>, VaultError> {
    let mut key = [0u8; KEY_LEN];
    getrandom::fill(&mut key).map_err(|_| VaultError::Rng)?;
    Ok(key.to_vec())
}

/// Stretch a passphrase into a 32-byte key with the fixed Argon2id parameters.
pub fn derive_key(passphrase: &[u8], salt: &[u8]) -> Result<Vec<u8>, VaultError> {
    derive_key_with(passphrase, salt, KDF_MEMORY_KIB, KDF_PASSES, KDF_LANES)
}

/// As `derive_key`, with explicit cost parameters. The tests use small costs; devices use the fixed ones.
pub fn derive_key_with(passphrase: &[u8], salt: &[u8], memory_kib: u32, passes: u32, lanes: u32) -> Result<Vec<u8>, VaultError> {
    if salt.len() != SALT_LEN {
        return Err(VaultError::BadSaltLength(salt.len()));
    }
    let params = Params::new(memory_kib, passes, lanes, Some(KEY_LEN)).map_err(|e| VaultError::Kdf(e.to_string()))?;
    let argon = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut out = [0u8; KEY_LEN];
    argon
        .hash_password_into(passphrase, salt, &mut out)
        .map_err(|e| VaultError::Kdf(e.to_string()))?;
    Ok(out.to_vec())
}

fn to_key(key: &[u8]) -> Result<[u8; KEY_LEN], VaultError> {
    <[u8; KEY_LEN]>::try_from(key).map_err(|_| VaultError::BadKeyLength(key.len()))
}

/// Seal `plaintext` under a 32-byte key. `aad` names the entry it belongs to.
pub fn seal(key: &[u8], aad: &[u8], plaintext: &[u8]) -> Result<Vec<u8>, VaultError> {
    let cipher = ChaCha20Poly1305::new(&to_key(key)?.into());
    let mut nonce = [0u8; NONCE_LEN];
    getrandom::fill(&mut nonce).map_err(|_| VaultError::Rng)?;
    let body = cipher
        .encrypt(&Nonce::from(nonce), Payload { msg: plaintext, aad })
        .map_err(|_| VaultError::OpenFailed)?;
    let mut out = Vec::with_capacity(NONCE_LEN + body.len());
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&body);
    Ok(out)
}

/// Open a sealed entry. Fails with the same error for any mismatch.
pub fn open(key: &[u8], aad: &[u8], sealed: &[u8]) -> Result<Vec<u8>, VaultError> {
    if sealed.len() < NONCE_LEN + TAG_LEN {
        return Err(VaultError::OpenFailed);
    }
    let cipher = ChaCha20Poly1305::new(&to_key(key)?.into());
    let (nonce, body) = sealed.split_at(NONCE_LEN);
    let nonce: [u8; NONCE_LEN] = nonce.try_into().expect("split at NONCE_LEN");
    cipher
        .decrypt(&Nonce::from(nonce), Payload { msg: body, aad })
        .map_err(|_| VaultError::OpenFailed)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Small costs keep the test suite fast. The derivation is the same code path.
    const TEST_MEMORY: u32 = 64;

    fn salt() -> Vec<u8> {
        vec![7u8; SALT_LEN]
    }

    #[test]
    fn the_same_passphrase_and_salt_derive_the_same_key() {
        let a = derive_key_with(b"correct horse", &salt(), TEST_MEMORY, 1, 1).unwrap();
        let b = derive_key_with(b"correct horse", &salt(), TEST_MEMORY, 1, 1).unwrap();
        assert_eq!(a, b);
        assert_eq!(a.len(), KEY_LEN);
    }

    #[test]
    fn a_different_passphrase_or_salt_derives_a_different_key() {
        let base = derive_key_with(b"correct horse", &salt(), TEST_MEMORY, 1, 1).unwrap();
        let other_pass = derive_key_with(b"correct horsE", &salt(), TEST_MEMORY, 1, 1).unwrap();
        let other_salt = derive_key_with(b"correct horse", &vec![8u8; SALT_LEN], TEST_MEMORY, 1, 1).unwrap();
        assert_ne!(base, other_pass);
        assert_ne!(base, other_salt);
    }

    #[test]
    fn a_short_salt_is_refused() {
        assert_eq!(derive_key(b"x", &[1u8; 4]), Err(VaultError::BadSaltLength(4)));
    }

    #[test]
    fn the_fixed_parameters_produce_a_key_of_the_right_length() {
        // One full-cost derivation, to confirm the shipped parameters work.
        let key = derive_key(b"test passphrase", &salt()).unwrap();
        assert_eq!(key.len(), KEY_LEN);
    }

    #[test]
    fn an_entry_round_trips_under_its_key_and_id() {
        let key = random_key().unwrap();
        let sealed = seal(&key, b"wifi:home", b"password: sunflower").unwrap();
        assert_eq!(open(&key, b"wifi:home", &sealed).unwrap(), b"password: sunflower");
    }

    #[test]
    fn a_wrong_key_fails_with_the_generic_error() {
        let key = random_key().unwrap();
        let other = random_key().unwrap();
        let sealed = seal(&key, b"id", b"secret").unwrap();
        assert_eq!(open(&other, b"id", &sealed), Err(VaultError::OpenFailed));
    }

    #[test]
    fn an_entry_moved_to_another_id_is_rejected() {
        let key = random_key().unwrap();
        let sealed = seal(&key, b"wifi:home", b"secret").unwrap();
        assert_eq!(open(&key, b"emergency:mum", &sealed), Err(VaultError::OpenFailed));
    }

    #[test]
    fn tampering_is_detected() {
        let key = random_key().unwrap();
        let mut sealed = seal(&key, b"id", b"secret").unwrap();
        let last = sealed.len() - 1;
        sealed[last] ^= 1;
        assert_eq!(open(&key, b"id", &sealed), Err(VaultError::OpenFailed));
    }

    #[test]
    fn the_plaintext_does_not_appear_in_the_sealed_bytes() {
        let key = random_key().unwrap();
        let text = b"blood type O negative";
        let sealed = seal(&key, b"medical", text).unwrap();
        assert!(!sealed.windows(text.len()).any(|w| w == text));
    }

    #[test]
    fn each_seal_uses_a_fresh_nonce() {
        let key = random_key().unwrap();
        let one = seal(&key, b"id", b"same").unwrap();
        let two = seal(&key, b"id", b"same").unwrap();
        assert_ne!(&one[..NONCE_LEN], &two[..NONCE_LEN]);
    }

    #[test]
    fn short_input_and_bad_keys_are_refused() {
        let key = random_key().unwrap();
        assert_eq!(open(&key, b"id", &[0u8; 5]), Err(VaultError::OpenFailed));
        assert_eq!(seal(&key[..10], b"id", b"x"), Err(VaultError::BadKeyLength(10)));
    }
}
