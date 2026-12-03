# ADR 0003: Identity model

Status: Accepted

## Context

There are no email addresses or passwords. Users join by typing a 6-digit room
code (Hub Mode) or by exchanging a Magic Link (P2P Mode).

## Decision

- Each device generates its own keypair on first run and keeps the private key
  in IndexedDB. The public key is its device identity.
- A device is admitted to a family room by presenting the 6-digit room code once.
  The code is short-lived and rate limited on the server (tpt-cortex).
- Admitted devices are recorded in the shared Yjs document. Vault keys are
  wrapped to each admitted device's public key (Phase 6).
- Losing a device means removing its key from the room. There is no account
  recovery.

## Consequences

- Identity is per device, not per person. A person with two phones has two
  identities.
- The room code is a bootstrap secret, not a long-lived credential.
