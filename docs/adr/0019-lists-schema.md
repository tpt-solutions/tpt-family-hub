# ADR 0019: Lists schema, ordering, and weekly resets

Status: Accepted. Deviates from the plan's "Yjs Array `items`" in one respect (ordering), for the reason below.

## Context

The Lists app holds shopping lists, chore lists and quick notes. Two family members may edit the
same list at the same time, from different devices, with or without a connection. Items are
added, ticked, reordered, renamed and deleted. Every edit must converge without losing or
duplicating items.

## Decision

Schema, in the shared Yjs document (`web/src/lib/lists/doc.js`):

- `lists`: a `Y.Map` from list id to a list `Y.Map` with `name`, `kind` (`shopping`, `chores`,
  `notes`), `resetWeekly`, `lastResetAt`, `createdAt`, and `items`, a `Y.Array` of item maps.
- Item: `id`, `text`, `category`, `done`, `doneBy`, `doneAt`, `assignee`, `pos`, `createdAt`.
- `listHistory`: an append-only `Y.Array` of completed chores (`listId`, `text`, `by`, `ts`).
- `listRules`: a `Y.Text` holding the editable categorisation rules, one category per line.

**Ordering is by `pos`, not by array index.** Moving an item swaps the `pos` values of two
neighbours. Deleting and re-inserting an item in a `Y.Array` would be the obvious move, but two
devices moving different items at once can then duplicate or lose one. A numeric field is a
last-writer-wins value per item, so concurrent moves converge to one order, with no duplicates.
The test `concurrent reorders from two devices converge` checks this.

**Ticking** writes `done`, `doneBy` and `doneAt` as one last-writer-wins group. Two devices
ticking the same item both write `done: true`, so they agree. A tick and an untick racing each
other end with one value on both sides; the test checks they agree.

**Chores** completed on two devices produce two history entries. That is the true record, since
two people did the chore. It is not deduplicated.

**Categorisation** is a rule table, `Category: keyword, keyword`, ordered. The first category
with a matching whole word wins, and plurals (`s`, `es`) match. Rules are shared in the
document, so both devices categorise the same way. Changing the rules does not re-categorise
existing items; they keep the category they were given.

**Templates** are created with a fixed id per template (`tpl_<key>`). Two devices creating the
template at once produce one list: the Yjs map keeps one of the two list maps, and both devices
converge on its items.

**Weekly reset** runs on each device when the app is open, and then once an hour. A list with
`resetWeekly` is unticked once after the most recent Sunday midnight in the device's own time
zone, and `lastResetAt` records it. Two devices in different time zones may each reset once in
the same week; the result is the same, since a reset only unticks.

## Consequences

- Lists sync through the same transports as chat, with no extra protocol.
- Reordering costs one write per move, not a rewrite of the array.
- The rule table is editable by the family and is not a fixed list in code. A mis-categorised
  item can be re-categorised by renaming it.
- Keyword matching is deliberately simple. "oatmeal" is not "oats"; a family wanting that would
  add the word to a rule.
- Presence and live cursors (the "live cursors" item in the plan) are not implemented. They need
  an ephemeral awareness channel that is separate from the document, and are left for a later ADR.
