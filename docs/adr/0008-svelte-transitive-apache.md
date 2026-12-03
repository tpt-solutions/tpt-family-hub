# ADR 0008: Svelte transitive Apache-2.0 packages

Status: Superseded by [ADR 0015](0015-preact-replaces-svelte.md). Option 2 was chosen.

## Context

Svelte 5 (MIT, the locked frontend choice) depends on two Apache-2.0-only
packages:

- `aria-query@5.3.1`, used by the compiler's accessibility checks
- `axobject-query@4.1.0`, used by the same checks

The licence audit fails on both. Under the policy these are forbidden.

## Options

1. Accept a documented exception for these two packages, in the audit config,
   with this ADR as the record.
2. Switch the frontend to a framework with no Apache-2.0 dependencies (for
   example Preact or SolidJS). This reopens a locked decision.
3. Vendor and patch Svelte to drop the accessibility-check dependencies. This is
   a large maintenance cost and is not recommended.

## Consequences until decided

`node tools/licence-audit.mjs web/node_modules` fails, so the CI licence job is
red. That is intended: it keeps the problem visible.
