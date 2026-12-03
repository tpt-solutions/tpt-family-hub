# ADR 0018: Chat log schema

Status: Accepted. Deviates from the per-room arrays in the project plan, for the reason below.

## Context

The project plan describes chat as one array per room. Two devices can create the same room
array while apart. Yjs then keeps only one of the two arrays under that key, so the messages in
the other one are lost when the devices meet.

## Decision

Chat is one append-only log, `doc.getArray('chat')`, of `Y.Map` messages:

```
{ id, room, author, authorName, ts, body, replyTo, reactions: Y.Map<"emoji|author" -> true> }
```

- `room` is a room id (`room_general`, `room_parents`, `room_kids`) or a DM key
  (`dm_<a>_<b>`, the two device keys sorted). DM bodies are ciphertext (ADR 0017).
- **Ordering.** Every device sorts by `(ts, id)`. Two messages with the same millisecond
  therefore appear in the same order everywhere.
- **Reactions** are keyed by `emoji|author`. Two devices toggling the same reaction converge
  to one reaction, not two. Each reaction carries no ordering of its own.
- **Threads** are direct replies: a message's `replyTo` names its parent. A thread is the
  root followed by its direct replies. Deeper nesting is shown flat under the root.
- **Unread counts** are local. The last-read time per conversation lives in localStorage
  (`tpt.lastRead.<key>`), since reading state is per device.
- **Message ids** are random UUIDs, so ids from different devices never collide.

## Consequences

- No room-creation race. The log exists from the start, and rooms are fixed names, so there is
  no shared structure that two devices could create differently.
- Because the log is one array, a room's history is filtered at read time (`conversation`).
  Family-scale histories make this cheap. Revisit it if the log reaches tens of thousands of
  messages.
- Concurrent appends from offline devices interleave in the Yjs array order, which can differ
  between devices. The UI does not show that order: it re-sorts by `(ts, id)`, so every device
  displays the same sequence. The merge test (`web/test/chat-doc.test.js`) checks this in both
  merge directions.
- Clocks are device clocks. A device with a wrong clock sorts its messages wrongly. Hub and
  peer sync do not correct for this.
- Reactions and message creation share one transaction, so a message never exists without its
  reactions map.
