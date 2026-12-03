//! Noise XX handshake and transport encryption, via the `snow` crate.
//!
//! Pattern: `Noise_XX_25519_ChaChaPoly_BLAKE2s`. XX gives mutual authentication
//! of static keys, with neither side needing the other's key in advance. That
//! matches the device-keypair identity model (docs/adr/0003-identity-model.md):
//! each device learns the other's static public key during the handshake.
//!
//! This module wraps `snow` so the rest of the code never handles Noise state
//! directly. Our own code does not implement the Noise state machine.

use snow::{Builder, HandshakeState, TransportState};

pub const PATTERN: &str = "Noise_XX_25519_ChaChaPoly_BLAKE2s";

/// Largest Noise message (spec limit).
pub const MAX_MESSAGE_LEN: usize = 65535;

#[derive(Debug)]
pub enum NoiseError {
    Snow(snow::Error),
    NotFinished,
    AlreadyFinished,
}

impl std::fmt::Display for NoiseError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            NoiseError::Snow(e) => write!(f, "noise error: {e}"),
            NoiseError::NotFinished => write!(f, "handshake is not finished"),
            NoiseError::AlreadyFinished => write!(f, "handshake is already finished"),
        }
    }
}

impl std::error::Error for NoiseError {}

impl From<snow::Error> for NoiseError {
    fn from(e: snow::Error) -> Self {
        NoiseError::Snow(e)
    }
}

/// A static X25519 keypair identifying one device.
#[derive(Clone)]
pub struct StaticKeypair {
    pub private: Vec<u8>,
    pub public: Vec<u8>,
}

impl std::fmt::Debug for StaticKeypair {
    // Never print the private key.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("StaticKeypair")
            .field("public", &hex(&self.public))
            .field("private", &"<redacted>")
            .finish()
    }
}

/// Generate a fresh device keypair using the platform RNG.
pub fn generate_keypair() -> Result<StaticKeypair, NoiseError> {
    let kp = Builder::new(PATTERN.parse().expect("valid pattern")).generate_keypair()?;
    Ok(StaticKeypair {
        private: kp.private,
        public: kp.public,
    })
}

/// One side of an in-progress XX handshake.
pub struct Handshake {
    state: Option<HandshakeState>,
    transport: Option<TransportState>,
    is_initiator: bool,
}

impl Handshake {
    pub fn initiator(local: &StaticKeypair) -> Result<Self, NoiseError> {
        Self::build(local, true)
    }

    pub fn responder(local: &StaticKeypair) -> Result<Self, NoiseError> {
        Self::build(local, false)
    }

    fn build(local: &StaticKeypair, initiator: bool) -> Result<Self, NoiseError> {
        let builder = Builder::new(PATTERN.parse().expect("valid pattern")).local_private_key(&local.private)?;
        let state = if initiator {
            builder.build_initiator()?
        } else {
            builder.build_responder()?
        };
        Ok(Handshake {
            state: Some(state),
            transport: None,
            is_initiator: initiator,
        })
    }

    /// Produce the next outgoing handshake message, with an optional payload.
    pub fn write_message(&mut self, payload: &[u8]) -> Result<Vec<u8>, NoiseError> {
        let state = self.state.as_mut().ok_or(NoiseError::AlreadyFinished)?;
        let mut buf = vec![0u8; MAX_MESSAGE_LEN];
        let n = state.write_message(payload, &mut buf)?;
        buf.truncate(n);
        self.advance()?;
        Ok(buf)
    }

    /// Consume the next incoming handshake message. Returns any payload it carried.
    pub fn read_message(&mut self, message: &[u8]) -> Result<Vec<u8>, NoiseError> {
        let state = self.state.as_mut().ok_or(NoiseError::AlreadyFinished)?;
        let mut buf = vec![0u8; MAX_MESSAGE_LEN];
        let n = state.read_message(message, &mut buf)?;
        buf.truncate(n);
        self.advance()?;
        Ok(buf)
    }

    /// Move to transport mode once the pattern has no messages left.
    fn advance(&mut self) -> Result<(), NoiseError> {
        if let Some(state) = self.state.as_ref() {
            if state.is_handshake_finished() {
                let state = self.state.take().expect("checked above");
                self.transport = Some(state.into_transport_mode()?);
            }
        }
        Ok(())
    }

    pub fn is_finished(&self) -> bool {
        self.transport.is_some()
    }

    pub fn is_initiator(&self) -> bool {
        self.is_initiator
    }

    /// The peer's static public key. Available once the handshake is finished.
    pub fn remote_static(&self) -> Result<Vec<u8>, NoiseError> {
        let t = self.transport.as_ref().ok_or(NoiseError::NotFinished)?;
        t.get_remote_static()
            .map(|k| k.to_vec())
            .ok_or(NoiseError::NotFinished)
    }

    /// Take the transport cipher. After this the handshake object is empty.
    pub fn into_transport(self) -> Result<Transport, NoiseError> {
        match self.transport {
            Some(inner) => Ok(Transport { inner }),
            None => Err(NoiseError::NotFinished),
        }
    }
}

/// Established encrypted channel. Each call to `encrypt` or `decrypt` is one message.
pub struct Transport {
    inner: TransportState,
}

impl Transport {
    pub fn encrypt(&mut self, plaintext: &[u8]) -> Result<Vec<u8>, NoiseError> {
        let mut buf = vec![0u8; plaintext.len() + 16];
        let n = self.inner.write_message(plaintext, &mut buf)?;
        buf.truncate(n);
        Ok(buf)
    }

    pub fn decrypt(&mut self, ciphertext: &[u8]) -> Result<Vec<u8>, NoiseError> {
        let mut buf = vec![0u8; ciphertext.len()];
        let n = self.inner.read_message(ciphertext, &mut buf)?;
        buf.truncate(n);
        Ok(buf)
    }

    pub fn remote_static(&self) -> Option<Vec<u8>> {
        self.inner.get_remote_static().map(|k| k.to_vec())
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Run the three XX messages between two in-memory peers.
    fn complete_handshake(a: &StaticKeypair, b: &StaticKeypair) -> (Handshake, Handshake) {
        let mut init = Handshake::initiator(a).unwrap();
        let mut resp = Handshake::responder(b).unwrap();
        let m1 = init.write_message(b"").unwrap();
        resp.read_message(&m1).unwrap();
        let m2 = resp.write_message(b"").unwrap();
        init.read_message(&m2).unwrap();
        let m3 = init.write_message(b"").unwrap();
        resp.read_message(&m3).unwrap();
        (init, resp)
    }

    #[test]
    fn xx_handshake_completes_and_authenticates_both_sides() {
        let alice = generate_keypair().unwrap();
        let bob = generate_keypair().unwrap();
        let (init, resp) = complete_handshake(&alice, &bob);
        assert!(init.is_finished() && resp.is_finished());
        assert_eq!(init.remote_static().unwrap(), bob.public);
        assert_eq!(resp.remote_static().unwrap(), alice.public);
    }

    #[test]
    fn transport_messages_round_trip_both_ways() {
        let alice = generate_keypair().unwrap();
        let bob = generate_keypair().unwrap();
        let (init, resp) = complete_handshake(&alice, &bob);
        let mut a = init.into_transport().unwrap();
        let mut b = resp.into_transport().unwrap();

        let ct = a.encrypt(b"pick up the kids at 3").unwrap();
        assert_ne!(&ct[..], b"pick up the kids at 3");
        assert_eq!(b.decrypt(&ct).unwrap(), b"pick up the kids at 3");

        let ct2 = b.encrypt(b"on my way").unwrap();
        assert_eq!(a.decrypt(&ct2).unwrap(), b"on my way");
    }

    #[test]
    fn tampered_ciphertext_is_rejected() {
        let alice = generate_keypair().unwrap();
        let bob = generate_keypair().unwrap();
        let (init, resp) = complete_handshake(&alice, &bob);
        let mut a = init.into_transport().unwrap();
        let mut b = resp.into_transport().unwrap();
        let mut ct = a.encrypt(b"secret").unwrap();
        ct[0] ^= 0x01;
        assert!(b.decrypt(&ct).is_err());
    }

    #[test]
    fn a_wrong_peer_key_is_visible_to_the_caller() {
        // XX does not pin keys. The caller must compare remote_static() with the expected device key.
        let alice = generate_keypair().unwrap();
        let bob = generate_keypair().unwrap();
        let mallory = generate_keypair().unwrap();
        let (init, _resp) = complete_handshake(&alice, &mallory);
        assert_ne!(init.remote_static().unwrap(), bob.public);
    }

    #[test]
    fn into_transport_before_finish_fails() {
        let alice = generate_keypair().unwrap();
        let init = Handshake::initiator(&alice).unwrap();
        assert!(matches!(init.into_transport(), Err(NoiseError::NotFinished)));
    }

    #[test]
    fn keypair_debug_output_hides_the_private_key() {
        let kp = generate_keypair().unwrap();
        let shown = format!("{kp:?}");
        assert!(shown.contains("<redacted>"));
        assert!(!shown.contains(&hex(&kp.private)));
    }
}
