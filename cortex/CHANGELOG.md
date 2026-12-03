# Changelog

All notable changes to `tpt-cortex` are recorded here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this crate follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.2.0]

First release of the tpt-family-hub v0.2 implementation (commit `e2aa645`).

### Added

- WebSocket signalling at `/ws`: create, join, signal, and ack operations.
- Room codes: six digits, OS-random with rejection sampling, expiring, and
  rate limited per client.
- SQLite store-and-forward queue for delayed sync, with ack-based deletion and
  retention purge.
- SigV4 query-string presigning for Wasabi, verified against the AWS example.
- `GET /api/presign` with room-membership proof.
- `GET /api/health`.
- Web Push: RFC 8291 payload encryption, VAPID (RFC 8292) authentication, and
  subscription and reminder tables in SQLite.
- Configuration from environment variables and the Home Assistant add-on options file.
- Static serving of the PWA build.
- Home Assistant add-on files and Dockerfile.
