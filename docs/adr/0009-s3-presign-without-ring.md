# ADR 0009: S3 SigV4 pre-signing on RustCrypto, not `ring`

Status: Accepted

## Context

The spec names `ring` for HMAC-SHA256. The `ring` crate's licence expression
includes Apache-2.0 (`Apache-2.0 AND ISC`), which fails our allow-list. The
`hmac` and `sha2` crates from RustCrypto are `MIT OR Apache-2.0`.

## Decision

Implement SigV4 presigning in `cortex/` with `hmac` and `sha2`, resolved to MIT.
Do not use `aws-sdk-rust`, which is denied in `deny.toml`.

## Consequences

- This replaces the spec's `ring` choice. It needs confirmation from the user.
