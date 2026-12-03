# Dependency licence policy

Owner: TPT Solutions. Applies to every inbound dependency in `web/`, `mesh/`,
`cortex/`, and `tools/`, including dev-only and transitive packages.

Outbound licence for our own code: **MIT OR Apache-2.0**.

## Allow-list

- `MIT`
- `BSD-2-Clause`
- `BSD-3-Clause`
- `Zlib`
- `ISC`
- `Unlicense`
- `CC0-1.0`
- `Unicode-3.0` and `BSL-1.0`: permissive, MIT-like. Added by ADR 0013 for `unicode-ident` and `ryu`.

## Forbidden

- `Apache-2.0` on its own (standalone)
- GPL, LGPL, AGPL, MPL, EPL, and any other copyleft licence
- Proprietary or unlicensed code, and packages with no licence field

## Dual-licensed packages

A package licensed `MIT OR Apache-2.0` (or any similar `OR` expression) is
accepted only when it is **resolved to its MIT clause**:

- **Rust:** build with `default-features = false`, enable only MIT-compatible
  feature flags, and confirm the result with `cargo deny check licenses`.
- **npm:** `tools/licence-audit.mjs` accepts an `OR` expression when any option
  is on the allow-list. Installing the package does not choose the clause for
  us, so a dual-licensed package must be recorded in an ADR when it is added.

## Recorded resolutions of dual-licensed packages

- **`argon2` 0.5** (`mesh/core`, MIT OR Apache-2.0, resolved to MIT). Built with
  `default-features = false` and the `alloc` feature only. Recorded in ADR 0021.
- **Web Push crates** (`cortex`, MIT OR Apache-2.0, resolved to MIT): `p256` 0.14 (ECDH and
  ECDSA), `aes-gcm` 0.11, `hkdf` 0.12, and `base64`. Added for RFC 8291 encryption and RFC 8292
  VAPID signing. Recorded in ADR 0023.
- **`qrcode-generator` 2.0.4** (`web`, MIT). Pinned exactly, used for the guest Wi-Fi QR code (ADR 0021).

## Known exceptions and open issues

Open decisions:

- Web: resolved by [ADR 0015](adr/0015-preact-replaces-svelte.md), which replaced Svelte with Preact.
- Rust: resolved by [ADR 0013](adr/0013-open-licence-decisions.md) and [ADR 0016](adr/0016-hyper-replaces-axum.md).
  Unicode-3.0 and BSL-1.0 are now on the allow-list.

No exceptions are in force.

## Enforcement

- `node tools/licence-audit.mjs web/node_modules` checks npm packages (zero dependencies).
- `cargo deny check licenses` checks Rust crates, configured by `deny.toml`.
- Both run in `.github/workflows/licence.yml` on every push and pull request.

## Adding a dependency

1. Check the licence of the package and of every transitive dependency it brings in.
2. If it is dual-licensed, record the MIT resolution in an ADR.
3. If there is no MIT-compatible option, stop and flag it. Do not add it.
4. Run both audits before committing.
