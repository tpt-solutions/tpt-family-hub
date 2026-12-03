# Changelog

All notable changes to `tpt-family-mesh-core` are recorded here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this crate follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.2.0]

First release of the tpt-family-hub v0.2 implementation (commit `e2aa645`).

### Added

- `signal`: framed Offer, Answer, and IceCandidate messages with versioned,
  length-prefixed encoding. Truncated or trailing bytes are rejected.
- `magic_link`: URL-safe Base64 of raw-DEFLATE signal frames, for `#join=` and
  `#reply=` links, with a length limit enforced at encode time.
- `noise`: Noise XX (`Noise_XX_25519_ChaChaPoly_BLAKE2s`) handshake and transport
  wrappers over `snow`.
- `peer`: pure per-peer state machine (Idle, Offering, Answering, Connected, Failed)
  with bounded retry.
- `mesh`: full-mesh bookkeeping and deterministic duplicate-link resolution.
- `dm`: end-to-end encrypted direct messages using X25519, HKDF-SHA256, and
  ChaCha20-Poly1305, bound to the sorted device key pair.
- `vault`: Argon2id key derivation and sealing with the entry id as associated data.
- `wasm` feature: `wasm-bindgen` bindings for the PWA.
