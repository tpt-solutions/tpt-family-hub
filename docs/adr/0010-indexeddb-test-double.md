# ADR 0010: IndexedDB tests use an in-house fake

Status: Accepted

## Context

The todo suggested `fake-indexeddb` as a dev-only test helper. It is
Apache-2.0, so it fails the policy.

## Decision

Write a small in-house fake of the IndexedDB subset the wrapper uses, under
`web/test/fake-indexeddb.js`. It is ours, so it is MIT, and it is only as large
as the wrapper needs.

## Consequences

- The fake can differ from real browsers. Browser-level checks (offline test,
  iOS Safari storage behaviour) stay on the device test list.
