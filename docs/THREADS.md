# Names of threads, and threads that are done

Matrix has threads, but no names for them and no way to close one. Kite adds both. Other apps don't show them. They ignore the events, and nothing breaks.

The server needs no setup. It stores these events like any others. Checked with Synapse and Tuwunel 2.1.1.

## What Kite sends

Both are ordinary room events that point at the message a thread starts from. In encrypted chats they're encrypted. The server then sees that a thread got a mark and which kind, but not the name, and not whether it was marked as done or opened again.

A name follows [MSC4558](https://github.com/matrix-org/matrix-spec-proposals/pull/4558), a proposal for the Matrix standard that was still open in December 2026. Until it's accepted, it asks apps to use this type:

```json
{
  "type": "moe.crafty.matrix.thread_name",
  "content": {
    "name": "Train to Lviv",
    "m.relates_to": { "rel_type": "moe.crafty.matrix.thread_name", "event_id": "$first_message" }
  }
}
```

The proposal has nothing about closing threads, and we found no other that does. This one is Kite's own, in the same shape:

```json
{
  "type": "app.kite.thread_done",
  "content": {
    "done": true,
    "m.relates_to": { "rel_type": "app.kite.thread_done", "event_id": "$first_message" }
  }
}
```

## Rules

- The newest event of a kind counts, in the server's order. An empty `name` removes the name. `"done": false` opens the thread again.
- Whoever wrote the first message can name the thread, and so can moderators. That's power level 50, or `moe.crafty.matrix.thread_name` in `m.room.power_levels` if it's set. Kite ignores names from anyone else.
- Everyone who can write in the chat can mark a thread as done or open it again, as in Zulip.
- A new reply doesn't open a thread that's done. It still counts as unread.
- The Recent list has every open thread, and those that are done only while they have something unread. The others are behind "Show more".
- If an event is deleted, the one before it counts again.
- When a thread moves to another chat, Kite sets its name and its mark again there.

## Notifications

In an encrypted chat the server can't tell a name from a message, so it would send a push for each. Kite adds a push rule to your account for each type (`app.kite.quiet.…`) that stops this. People who never used Kite don't have the rule, so their app may show an unread message that isn't there.

## When there is a standard

The types are at the top of `src/matrix/threadRules.ts`. Kite sends the first type in each list and reads all of them.

- **Names.** Kite already reads `m.thread.name`, the type the proposal will use once it's accepted. When your server and the other apps know it, put it first in `NAME_TYPES`. Old names stay, because Kite keeps reading both.
- **Done.** If a standard type appears, put it first in `DONE_TYPES` and keep `app.kite.thread_done` after it. If its content looks different, teach `readMarks` to read that too.

Between two types the later time wins, because the server only orders each type by itself. Nothing has to be converted, and old and new versions of Kite can be used side by side. An old version just doesn't see what's written in the new type.

If the final standard differs from the draft, compare it with "Rules" above.

## Where it is in the code

| File | What it does |
| --- | --- |
| `src/matrix/threadRules.ts` | Types and rules. Tests in `tests/threadRules.test.ts` |
| `src/matrix/threadMarks.ts` | Reads, keeps and changes them |
| `src/features/chat/threadActions.tsx` | Menu entries |
| `e2e/thread-marks.spec.ts` | Two people in an encrypted chat, a restart, a new device |

Kite asks the server about each thread once, and again after a gap in the sync. It keeps the answer on the device as the server sent it, so names from encrypted chats aren't stored in readable form.
