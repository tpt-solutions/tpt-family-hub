//! End-to-end encrypted direct messages (docs/adr/0017-dm-encryption.md).
//!
//! Two devices share a key through X25519 Diffie-Hellman on their device keypairs. The
//! key used for a conversation is HKDF-SHA256 of that shared secret, bound to the sorted
//! pair of device public keys. Each message is sealed with ChaCha20-Poly1305 under a fresh
//! random 96-bit nonce, and the conversation name is authenticated as associated data, so a
//! ciphertext cannot be moved into another conversation.
//!
//! Sealed format: `nonce (12 bytes) || ciphertext || tag (16 bytes)`.
//!
//! Licences: x25519-dalek (BSD-3-Clause), hkdf, chacha20poly1305 (MIT OR Apache-2.0, resolved
//! to MIT). The OS RNG supplies nonces through getrandom, as elsewhere in the crate.

use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{ChaCha20Poly1305, Nonce};
use hkdf::Hkdf;
use sha2::Sha256;
use x25519_dalek::{PublicKey, StaticSecret};

pub const KEY_LEN: usize = 32;
pub const NONCE_LEN: usize = 12;
pub const TAG_LEN: usize = 16;
const HKDF_INFO_PREFIX: &[u8] = b"tpt-family-hub dm v1";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DmError {
    BadKeyLength(usize),
    /// The peer's key is a low-order point, so the shared secret is all zeros.
    WeakSharedSecret,
    /// Ciphertext too short, or failed authentication (wrong key, wrong conversation, or tampering).
    OpenFailed,
    Rng,
}

impl std::fmt::Display for DmError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            DmError::BadKeyLength(n) => write!(f, "key must be 32 bytes, got {n}"),
            DmError::WeakSharedSecret => write!(f, "peer key is not valid for key agreement"),
            DmError::OpenFailed => write!(f, "message could not be decrypted"),
            DmError::Rng => write!(f, "random source unavailable"),
        }
    }
}

impl std::error::Error for DmError {}

fn to_key(bytes: &[u8]) -> Result<[u8; 32], DmError> {
    <[u8; 32]>::try_from(bytes).map_err(|_| DmError::BadKeyLength(bytes.len()))
}

/// The X25519 public key for a private key.
pub fn public_from_private(private: &[u8]) -> Result<Vec<u8>, DmError> {
    let secret = StaticSecret::from(to_key(private)?);
    Ok(PublicKey::from(&secret).as_bytes().to_vec())
}

/// Derive the 32-byte conversation key for `private` talking to `their_public`.
///
/// Both sides compute the same key: the info string includes the sorted pair of public keys,
/// so the key does not depend on who is "me".
pub fn conversation_key(private: &[u8], their_public: &[u8]) -> Result<[u8; KEY_LEN], DmError> {
    let secret = StaticSecret::from(to_key(private)?);
    let theirs = PublicKey::from(to_key(their_public)?);
    let mine = PublicKey::from(&secret);
    let shared = secret.diffie_hellman(&theirs);
    if !shared.was_contributory() {
        return Err(DmError::WeakSharedSecret);
    }

    let (lo, hi) = if mine.as_bytes() <= theirs.as_bytes() {
        (mine.as_bytes(), theirs.as_bytes())
    } else {
        (theirs.as_bytes(), mine.as_bytes())
    };
    let mut info = Vec::with_capacity(HKDF_INFO_PREFIX.len() + 64);
    info.extend_from_slice(HKDF_INFO_PREFIX);
    info.extend_from_slice(lo);
    info.extend_from_slice(hi);

    let hk = Hkdf::<Sha256>::new(None, shared.as_bytes());
    let mut key = [0u8; KEY_LEN];
    hk.expand(&info, &mut key).expect("32 bytes is a valid HKDF output length");
    Ok(key)
}

/// Seal `plaintext` for the conversation with `their_public`. `aad` names the conversation.
pub fn seal(private: &[u8], their_public: &[u8], aad: &[u8], plaintext: &[u8]) -> Result<Vec<u8>, DmError> {
    let key = conversation_key(private, their_public)?;
    let cipher = ChaCha20Poly1305::new(&key.into());
    let mut nonce_bytes = [0u8; NONCE_LEN];
    getrandom::fill(&mut nonce_bytes).map_err(|_| DmError::Rng)?;
    let ciphertext = cipher
        .encrypt(
            &Nonce::from(nonce_bytes),
            Payload {
                msg: plaintext,
                aad,
            },
        )
        .map_err(|_| DmError::OpenFailed)?;
    let mut out = Vec::with_capacity(NONCE_LEN + ciphertext.len());
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

/// Open a sealed message from `their_public`. Fails on any mismatch, without saying which part.
pub fn open(private: &[u8], their_public: &[u8], aad: &[u8], sealed: &[u8]) -> Result<Vec<u8>, DmError> {
    if sealed.len() < NONCE_LEN + TAG_LEN {
        return Err(DmError::OpenFailed);
    }
    let key = conversation_key(private, their_public)?;
    let cipher = ChaCha20Poly1305::new(&key.into());
    let (nonce, body) = sealed.split_at(NONCE_LEN);
    let nonce: [u8; NONCE_LEN] = nonce.try_into().expect("split at NONCE_LEN");
    cipher
        .decrypt(
            &Nonce::from(nonce),
            Payload {
                msg: body,
                aad,
            },
        )
        .map_err(|_| DmError::OpenFailed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keypair() -> (Vec<u8>, Vec<u8>) {
        let mut sk = [0u8; 32];
        getrandom::fill(&mut sk).unwrap();
        let public = public_from_private(&sk).unwrap();
        (sk.to_vec(), public)
    }

    #[test]
    fn both_sides_derive_the_same_conversation_key() {
        let (a_sk, a_pk) = keypair();
        let (b_sk, b_pk) = keypair();
        assert_eq!(conversation_key(&a_sk, &b_pk).unwrap(), conversation_key(&b_sk, &a_pk).unwrap());
    }

    #[test]
    fn a_message_round_trips_between_two_devices() {
        let (a_sk, _a_pk) = keypair();
        let (b_sk, b_pk) = keypair();
        let a_pk = public_from_private(&a_sk).unwrap();
        let aad = b"dm_a_b";
        let sealed = seal(&a_sk, &b_pk, aad, b"pick up milk").unwrap();
        assert_eq!(open(&b_sk, &a_pk, aad, &sealed).unwrap(), b"pick up milk");
    }

    #[test]
    fn a_third_device_cannot_open_the_message() {
        let (a_sk, _) = keypair();
        let (_b_sk, b_pk) = keypair();
        let (c_sk, _c_pk) = keypair();
        let sealed = seal(&a_sk, &b_pk, b"dm", b"secret").unwrap();
        let a_pk = public_from_private(&a_sk).unwrap();
        assert_eq!(open(&c_sk, &a_pk, b"dm", &sealed), Err(DmError::OpenFailed));
    }

    #[test]
    fn a_ciphertext_moved_to_another_conversation_is_rejected() {
        let (a_sk, _) = keypair();
        let (b_sk, b_pk) = keypair();
        let a_pk = public_from_private(&a_sk).unwrap();
        let sealed = seal(&a_sk, &b_pk, b"dm_a_b", b"hi").unwrap();
        assert_eq!(open(&b_sk, &a_pk, b"dm_a_c", &sealed), Err(DmError::OpenFailed));
    }

    #[test]
    fn tampering_is_detected() {
        let (a_sk, _) = keypair();
        let (b_sk, b_pk) = keypair();
        let a_pk = public_from_private(&a_sk).unwrap();
        let mut sealed = seal(&a_sk, &b_pk, b"dm", b"hi").unwrap();
        let last = sealed.len() - 1;
        sealed[last] ^= 1;
        assert_eq!(open(&b_sk, &a_pk, b"dm", &sealed), Err(DmError::OpenFailed));
    }

    #[test]
    fn each_seal_uses_a_fresh_nonce() {
        let (a_sk, _) = keypair();
        let (_b_sk, b_pk) = keypair();
        let one = seal(&a_sk, &b_pk, b"dm", b"same").unwrap();
        let two = seal(&a_sk, &b_pk, b"dm", b"same").unwrap();
        assert_ne!(one, two);
        assert_ne!(&one[..NONCE_LEN], &two[..NONCE_LEN]);
    }

    #[test]
    fn the_plaintext_does_not_appear_in_the_sealed_bytes() {
        let (a_sk, _) = keypair();
        let (_b_sk, b_pk) = keypair();
        let text = b"the vault code is 4411";
        let sealed = seal(&a_sk, &b_pk, b"dm", text).unwrap();
        assert!(!sealed.windows(text.len()).any(|w| w == text));
    }

    #[test]
    fn short_or_bad_input_is_refused() {
        let (a_sk, _) = keypair();
        let (_b_sk, b_pk) = keypair();
        assert_eq!(seal(&a_sk[..10], &b_pk, b"", b"x"), Err(DmError::BadKeyLength(10)));
        assert_eq!(open(&a_sk, &b_pk, b"", &[0u8; 5]), Err(DmError::OpenFailed));
    }

    #[test]
    fn low_order_public_key_is_rejected() {
        let (a_sk, _) = keypair();
        let zero = [0u8; 32];
        assert_eq!(conversation_key(&a_sk, &zero), Err(DmError::WeakSharedSecret));
    }
}
