# ADR 0004: Plain JavaScript with JSDoc, not TypeScript

Status: Accepted

## Context

The Phase 1 plan says "Vite, TypeScript". TypeScript is licensed Apache-2.0 and
is not on the allow-list, so it cannot be an inbound dependency under the
dependency policy. Type checking tools also need TypeScript, so they are excluded too.

## Decision

Write the web app in plain JavaScript (ES modules), with JSDoc comments for the
types that matter (the IndexedDB wrapper and the mesh bindings).

## Consequences

- There is no compile-time type checking in `web/`. Tests carry more of that load.
- Reopen this ADR if TPT Solutions decides to allow Apache-2.0 for dev-only tools.
