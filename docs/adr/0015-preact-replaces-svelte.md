# ADR 0015: Preact replaces Svelte

Status: Accepted. Supersedes [ADR 0008](0008-svelte-transitive-apache.md) and the Svelte choice in the locked decisions.

## Context

Svelte 5 (MIT) depends on `aria-query` and `axobject-query`, both Apache-2.0 only.
Those are forbidden, and the npm licence audit could not pass with Svelte. The options in
ADR 0008 were an exception, a framework change, or patching Svelte. The first two were the
realistic ones. We chose a framework change, since an exception would have kept a
forbidden licence in the build indefinitely.

## Decision

Use **Preact 11.2.0** (MIT, no dependencies) with JSX compiled by Vite's built-in esbuild
(`jsx: 'automatic'`, `jsxImportSource: 'preact'`). No framework plugin is needed.

Rejected: `htm` (Apache-2.0), `lit` (BSD-3-Clause, reasonable but more ceremony for this
app), and SolidJS (MIT, but a larger dependency tree that is still changing quickly).

## Consequences

- The npm dependency tree is 19 packages, all on the allow-list. The licence audit passes.
- Components are `.jsx` files and styles live in one stylesheet (`web/src/styles.css`).
  Svelte's scoped styles are gone, so class names need to stay distinct.
- Preact's hooks replace Svelte runes. The rest of the app logic in `web/src/lib/` did not change.
