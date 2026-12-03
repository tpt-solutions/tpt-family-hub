//! tpt-family-mesh-core: transport primitives for tpt-family-hub.
//!
//! Licence: MIT OR Apache-2.0 (TPT Solutions).
//!
//! Modules:
//! - [`signal`]: framed signalling messages (SDP offer/answer, ICE candidates).
//! - [`magic_link`]: compressed, URL-safe encoding of signals for SMS/WhatsApp exchange (P2P Mode).
//! - [`noise`]: Noise XX handshake and transport encryption, via `snow`.
//! - [`peer`]: per-peer connection state machine with retry.
//! - [`mesh`]: full-mesh bookkeeping, including duplicate-link resolution.
//! - [`dm`]: end-to-end encrypted direct messages (X25519, HKDF, ChaCha20-Poly1305).

pub mod dm;
pub mod magic_link;
pub mod mesh;
pub mod noise;
pub mod peer;
pub mod signal;
pub mod vault;

#[cfg(feature = "wasm")]
pub mod wasm;

/// Protocol version carried in every signal frame. Bump on any wire change.
pub const PROTOCOL_VERSION: u8 = 1;
