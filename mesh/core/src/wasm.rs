//! WebAssembly bindings for the PWA. Compiled only with the `wasm` feature.
//!
//! The JavaScript API is deliberately small: Magic Link encode/decode, key
//! generation, and a Noise XX handshake with transport encryption. Signalling
//! over the Hub WebSocket reuses the same framing (`Signal::encode`) on the JS side.

use wasm_bindgen::prelude::*;

use crate::magic_link::{self, LinkKind};
use crate::noise::{self, Handshake, StaticKeypair, Transport};
use crate::signal::Signal;

fn js_err(e: impl std::fmt::Display) -> JsValue {
    JsValue::from_str(&e.to_string())
}

/// Encode an SDP offer as a `#join=` Magic Link.
#[wasm_bindgen(js_name = encodeJoinLink)]
pub fn encode_join_link(sdp: &str) -> Result<String, JsValue> {
    magic_link::encode(LinkKind::Join, &Signal::Offer { sdp: sdp.into() }).map_err(js_err)
}

/// Encode an SDP answer as a `#reply=` Magic Link.
#[wasm_bindgen(js_name = encodeReplyLink)]
pub fn encode_reply_link(sdp: &str) -> Result<String, JsValue> {
    magic_link::encode(LinkKind::Reply, &Signal::Answer { sdp: sdp.into() }).map_err(js_err)
}

/// A decoded Magic Link: `kind` is "join" or "reply", `sdp` is the session description.
#[wasm_bindgen]
pub struct DecodedLink {
    kind: String,
    sdp: String,
}

#[wasm_bindgen]
impl DecodedLink {
    #[wasm_bindgen(getter)]
    pub fn kind(&self) -> String {
        self.kind.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn sdp(&self) -> String {
        self.sdp.clone()
    }
}

/// Decode any Magic Link (full URL or fragment).
#[wasm_bindgen(js_name = decodeLink)]
pub fn decode_link(input: &str) -> Result<DecodedLink, JsValue> {
    let (kind, signal) = magic_link::decode(input).map_err(js_err)?;
    let sdp = match signal {
        Signal::Offer { sdp } | Signal::Answer { sdp } => sdp,
        Signal::IceCandidate { .. } => return Err(js_err("a Magic Link must carry an SDP, not an ICE candidate")),
    };
    Ok(DecodedLink {
        kind: match kind {
            LinkKind::Join => "join".into(),
            LinkKind::Reply => "reply".into(),
        },
        sdp,
    })
}

/// A device keypair. The private key stays in IndexedDB; only the public key is shared.
#[wasm_bindgen]
pub struct DeviceKeypair {
    inner: StaticKeypair,
}

#[wasm_bindgen]
impl DeviceKeypair {
    #[wasm_bindgen(getter)]
    pub fn public(&self) -> Vec<u8> {
        self.inner.public.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn private(&self) -> Vec<u8> {
        self.inner.private.clone()
    }
}

#[wasm_bindgen(js_name = generateKeypair)]
pub fn generate_keypair() -> Result<DeviceKeypair, JsValue> {
    Ok(DeviceKeypair {
        inner: noise::generate_keypair().map_err(js_err)?,
    })
}

/// A Noise XX handshake in progress. Role is decided by the constructor.
#[wasm_bindgen]
pub struct NoiseHandshake {
    inner: Option<Handshake>,
}

#[wasm_bindgen]
impl NoiseHandshake {
    #[wasm_bindgen(js_name = initiator)]
    pub fn initiator(private_key: &[u8], public_key: &[u8]) -> Result<NoiseHandshake, JsValue> {
        let kp = StaticKeypair {
            private: private_key.to_vec(),
            public: public_key.to_vec(),
        };
        Ok(NoiseHandshake {
            inner: Some(Handshake::initiator(&kp).map_err(js_err)?),
        })
    }

    #[wasm_bindgen(js_name = responder)]
    pub fn responder(private_key: &[u8], public_key: &[u8]) -> Result<NoiseHandshake, JsValue> {
        let kp = StaticKeypair {
            private: private_key.to_vec(),
            public: public_key.to_vec(),
        };
        Ok(NoiseHandshake {
            inner: Some(Handshake::responder(&kp).map_err(js_err)?),
        })
    }

    #[wasm_bindgen(js_name = writeMessage)]
    pub fn write_message(&mut self, payload: &[u8]) -> Result<Vec<u8>, JsValue> {
        self.handshake_mut()?.write_message(payload).map_err(js_err)
    }

    #[wasm_bindgen(js_name = readMessage)]
    pub fn read_message(&mut self, message: &[u8]) -> Result<Vec<u8>, JsValue> {
        self.handshake_mut()?.read_message(message).map_err(js_err)
    }

    #[wasm_bindgen(getter)]
    pub fn finished(&self) -> bool {
        self.inner.as_ref().is_some_and(|h| h.is_finished())
    }

    /// The peer's static public key. Compare it with the expected device key.
    #[wasm_bindgen(js_name = remoteStatic)]
    pub fn remote_static(&self) -> Result<Vec<u8>, JsValue> {
        self.inner
            .as_ref()
            .ok_or_else(|| js_err("handshake already consumed"))?
            .remote_static()
            .map_err(js_err)
    }

    /// Move to encrypted transport. The handshake object cannot be used afterwards.
    #[wasm_bindgen(js_name = intoTransport)]
    pub fn into_transport(&mut self) -> Result<NoiseTransport, JsValue> {
        let h = self.inner.take().ok_or_else(|| js_err("handshake already consumed"))?;
        let t: Transport = h.into_transport().map_err(js_err)?;
        Ok(NoiseTransport { inner: t })
    }

    fn handshake_mut(&mut self) -> Result<&mut Handshake, JsValue> {
        self.inner.as_mut().ok_or_else(|| js_err("handshake already consumed"))
    }
}

/// Encrypted channel after the handshake. Each call is one message.
#[wasm_bindgen]
pub struct NoiseTransport {
    inner: Transport,
}

#[wasm_bindgen]
impl NoiseTransport {
    pub fn encrypt(&mut self, plaintext: &[u8]) -> Result<Vec<u8>, JsValue> {
        self.inner.encrypt(plaintext).map_err(js_err)
    }

    pub fn decrypt(&mut self, ciphertext: &[u8]) -> Result<Vec<u8>, JsValue> {
        self.inner.decrypt(ciphertext).map_err(js_err)
    }
}

/// The X25519 public key for a private key (32 bytes each).
#[wasm_bindgen(js_name = publicFromPrivate)]
pub fn public_from_private(private: &[u8]) -> Result<Vec<u8>, JsValue> {
    crate::dm::public_from_private(private).map_err(js_err)
}

/// Seal a direct message. `aad` names the conversation (for example "dm_<a>_<b>").
#[wasm_bindgen(js_name = dmSeal)]
pub fn dm_seal(my_private: &[u8], their_public: &[u8], aad: &[u8], plaintext: &[u8]) -> Result<Vec<u8>, JsValue> {
    crate::dm::seal(my_private, their_public, aad, plaintext).map_err(js_err)
}

/// A fresh 16-byte salt for a new family passphrase.
#[wasm_bindgen(js_name = vaultRandomSalt)]
pub fn vault_random_salt() -> Result<Vec<u8>, JsValue> {
    crate::vault::random_salt().map_err(js_err)
}

/// A fresh 32-byte vault key.
#[wasm_bindgen(js_name = vaultRandomKey)]
pub fn vault_random_key() -> Result<Vec<u8>, JsValue> {
    crate::vault::random_key().map_err(js_err)
}

/// Stretch a passphrase with Argon2id into a 32-byte key (ADR 0021).
#[wasm_bindgen(js_name = vaultDeriveKey)]
pub fn vault_derive_key(passphrase: &[u8], salt: &[u8]) -> Result<Vec<u8>, JsValue> {
    crate::vault::derive_key(passphrase, salt).map_err(js_err)
}

/// Seal a vault entry under a 32-byte key. `aad` is the entry id.
#[wasm_bindgen(js_name = vaultSeal)]
pub fn vault_seal(key: &[u8], aad: &[u8], plaintext: &[u8]) -> Result<Vec<u8>, JsValue> {
    crate::vault::seal(key, aad, plaintext).map_err(js_err)
}

/// Open a vault entry. Fails with one generic error on any mismatch.
#[wasm_bindgen(js_name = vaultOpen)]
pub fn vault_open(key: &[u8], aad: &[u8], sealed: &[u8]) -> Result<Vec<u8>, JsValue> {
    crate::vault::open(key, aad, sealed).map_err(js_err)
}

/// Open a sealed direct message. Fails with one generic error on any mismatch.
#[wasm_bindgen(js_name = dmOpen)]
pub fn dm_open(my_private: &[u8], their_public: &[u8], aad: &[u8], sealed: &[u8]) -> Result<Vec<u8>, JsValue> {
    crate::dm::open(my_private, their_public, aad, sealed).map_err(js_err)
}
