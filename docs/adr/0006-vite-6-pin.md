# ADR 0006: Vite pinned to 6.x

Status: Accepted

## Context

Vite 8 makes `lightningcss` (MPL-2.0) a regular dependency. Vite 6 lists it only
as an optional peer, so a default install does not pull it in.

## Decision

Pin `vite` to `6.4.6` (exact). JSX is compiled by Vite's built-in esbuild, so no framework plugin is needed.

## Consequences

- We miss newer Vite releases until the licence situation changes. Revisit when
  Vite drops or relicenses `lightningcss`.
