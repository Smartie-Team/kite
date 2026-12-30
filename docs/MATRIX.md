# What Kite adds to Matrix

Kite works with any Matrix homeserver and needs no plugin or setting there. Where the standard has no way to say something, Kite adds a field of its own to an ordinary event. Apps that don't know the field ignore it. This page lists all of them, so other apps can read them too.

Names that start with `app.kite.` are Kite's. They're all in [`src/config.ts`](../src/config.ts) and [`src/matrix/threadRules.ts`](../src/matrix/threadRules.ts).

## In messages

In encrypted chats these fields are encrypted with the rest of the message, so the server doesn't see them.

### Voice with text

An `m.audio` event as in [MSC3245](https://github.com/matrix-org/matrix-spec-proposals/pull/3245), with the words as its caption. `app.kite.transcript` adds when each word was said, so Kite can highlight the words during playback:

```json
{
  "msgtype": "m.audio",
  "body": "See you at noon",
  "filename": "voice.m4a",
  "org.matrix.msc3245.voice": {},
  "app.kite.transcript": {
    "words_ms": [["See", 120, 340], ["you", 340, 460], ["at", 460, 560], ["noon", 560, 980]]
  }
}
```

Each word has its text, its start and its end in milliseconds. A fourth value, `1`, means that no space goes before it. The times count only while the words add up to the caption, so an edited caption simply loses them. Kite leaves them out when they'd take more than 20 KB.

**In other apps** it's a voice message. The text shows if the app supports captions.

### Several photos in one message

Not Kite's own: this is the gallery from [MSC4274](https://github.com/matrix-org/matrix-spec-proposals/pull/4274), written the way Element X writes it, as `dm.filament.gallery`. Kite also reads the later name, `m.gallery`. Up to 30 photos and videos go into one message, so reactions, replies and threads are about all of them.

**In other apps** without galleries only the caption shows, and nothing says that there are photos. Versions of Kite before 0.4 are among them. "Several photos as one message" in Settings > Data and storage turns it off, and then every photo is a message of its own. Kite still shows photos that came one right after the other as an album.

### Forwarded and moved messages

```json
{ "app.kite.forwarded_from": { "user_id": "@ida:example.org", "name": "Ida" } }
```
```json
{ "app.kite.moved_from": { "user_id": "@ida:example.org", "name": "Ida", "ts": 1766830000000 } }
```

A moved message is a copy with this field. The original is deleted once the copy has arrived. Replies in the message's thread move along, reactions don't. Polls and live locations can't be moved, because they'd lose their votes and updates.

**In other apps** both look like messages from whoever forwarded or moved them.

**Nobody can check these claims.** Whoever sends the event writes the name into it.

### Round video

`"app.kite.round_video": true` on an `m.video` event means a video message, shown as a circle. **In other apps** it's a normal video.

## Threads with names

Thread names and "done" marks are events of their own, with a push rule that keeps them quiet. They have [their own page](THREADS.md), with the rules and the way to a future standard.

## Notifications for one thread

A thread can notify about every reply, only about mentions, or not at all, whatever its chat does. Matrix has no setting for that, but its push rules can express it. Kite adds override rules named `app.kite.thread.<id of the first message>`, which match `m.relates_to` with the type `m.thread` and that id. "Only mentions" is three rules: one that silences the thread, and above it one for mentions of you and one for `@room`.

The server follows these rules itself, so they hold on all your devices, in other apps and for pushes while Kite is closed. The id of the thread is readable in encrypted chats too. Mentions aren't, so with "Only mentions" in an encrypted chat nothing arrives while Kite is closed.

## In your account

This is account data, which only your own devices get. The server stores it in readable form.

| Type | Contents |
| --- | --- |
| `app.kite.folders` | Chat folders: name, rules, and chats that are always in or out. `order` is the order of the tabs: the ids of folders, and `space:` with the room id for spaces |
| `app.kite.settings` | Settings that are the same on all devices: the quick reaction, colours, background, tabs, time format, what others see, link previews and maps, and what a recording sends. Your server can read them. Theme, text size, notifications and downloads stay on each device |
| `app.kite.draft`, between your own devices | An encrypted to-device message: `room_id`, `thread_id` for a thread, `text`, and `at`, when it changed. Empty text removes the draft |
| `app.kite.reminders` | `items`: for each event id the `room`, the `thread` if it's in one, and `at`, when to come back to it. Your server can read when and where, not what |
| `app.kite.saved_messages` | The `room_id` of Saved Messages, an ordinary encrypted room with only you in it |
| `app.kite.saved_gifs` | Saved GIFs from unencrypted chats. Those from encrypted chats stay on the device, because the server would get their keys |
| `app.kite.archived`, per chat | `after`: the time of the newest message when you archived the chat. A newer one brings it back. Muted chats stay |

## What Kite uses differently

- **Archive** is the standard tag `m.lowpriority`, and a pinned chat is `m.favourite`. Other apps show them as low priority and favourites.
- **A channel** is a room where writing takes more rights than a new member has. There's no marker, so any such room shows up as a channel, and other apps see a normal room.
- **Spaces** appear as folder tabs above the chats.
- **Replies in threads count apart** from messages in the chat.
- **Photos sent together** are separate messages in Matrix. Kite shows them as one, and treats them as one: a thread, a reaction or a link that belongs to any of them belongs to all. Kite's own go on the last photo, which has the caption.

## Proposals Kite already uses

These aren't in the standard yet, or were only accepted lately. Kite sends the temporary names that other apps use as well.

| For | Proposal |
| --- | --- |
| Voice messages | MSC3245, MSC1767 |
| Polls | MSC3381 |
| Locations, live locations | MSC3488, MSC3672 |
| Stickers and custom emoji | MSC2545 |
| Spoilers on media | MSC4193 |
| Scheduled messages, if the server supports it | MSC4140 |
| Auto-delete, if the server supports it | MSC1763 |
| QR sign-in | MSC4108 |
| Group calls and ringing | MSC3401, MSC4143, MSC4075 |
| Thread names | MSC4558 |
