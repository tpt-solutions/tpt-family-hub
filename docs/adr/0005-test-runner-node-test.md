# ADR 0005: Test runner is `node:test`, not Vitest

Status: Accepted

## Context

Vitest (MIT) brings in `expect-type`, which is Apache-2.0 and fails the licence
audit. Node 22 ships a test runner with no dependencies.

## Decision

Use `node:test` and `node:assert/strict`. Run with `node --test`.

## Consequences

- There is no watch mode and no coverage tool out of the box.
- The dependency tree stays small.
