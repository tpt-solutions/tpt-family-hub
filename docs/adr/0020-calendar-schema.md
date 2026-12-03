# ADR 0020: Calendar schema and edit conflicts

Status: Accepted.

## Context

Family members add and change events on their own devices, often while apart. The plan asks for
per-event metadata, and for conflicts to be shown when two edits collide. Last-writer-wins alone
would silently drop one edit. A family calendar should show both.

## Decision

Each event is a Yjs map holding an immutable revision log.

- `calEvents`: a `Y.Map` from event id to `{ id, deleted, revs }`.
- `revs`: a `Y.Map` from revision id to a revision, written once and never changed:
  `{ base: revId[], by, at, title, start, end, assignees, location, recurrence }`.
- `base` names the revisions this one was made from.
- A **head** is a revision that no other revision lists as a base.

Rules:

- One head: the event is shown as that head. Nothing is in conflict.
- Several heads: two devices edited the same event apart. Every device shows the same heads,
  sorted by time and then revision id, so the panel reads the same everywhere. The first head is
  shown on the calendar, and the conflict panel lists them all.
- **Editing** creates a revision whose base is every current head. Editing a conflicted event
  therefore resolves the conflict with the edited content.
- **Keep this one** creates a revision with the chosen head's content, based on every head.
- **Delete** sets `deleted` on the event. A delete wins over an edit made on another device, and
  the event is removed on both. The edit is kept in the revision log, so it is not lost data.
- Validation: a title is required, end must not be before start, and repeat must be a known value.

## Consequences

- Concurrent edits are never silently discarded. The revision log grows with each edit. For a
  family calendar that is a few hundred revisions a year; it is not compacted yet.
- Yjs merges the revision maps by key, so the same revision reaching two devices is harmless.
- "Who changed it" is visible through `by` and `at`, as the plan asks.
- Recurrence steps by 24 hours and 7 days. Across a daylight-saving change, a recurring event can
  start an hour early or late. Local-calendar stepping is the fix, and it is deferred.
- Not implemented yet, from the plan: reminders (Web Push through tpt-cortex, and local
  notifications in P2P Mode), the location-share prompt and its consent, and chat-to-event
  suggestions. Each needs its own decision, recorded in a later ADR.
- Colours: the palette in `web/src/lib/calendar/model.js` passes WCAG AA (4.5:1) with white text,
  checked by a test. A family member's colour is derived from their name, so it is stable without
  any stored setting.
