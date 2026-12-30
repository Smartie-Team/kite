<div align="center">
<img src="public/icon-512.png" width="96" alt="">

# Kite

**A Matrix client for iPhone, Mac and the web, inspired by Telegram and Zulip.**

[What's different](#whats-different) · [Try it](#try-it) · [How it works](docs/HOW-IT-WORKS.md) · [What it adds to Matrix](docs/MATRIX.md) · [Contributing](CONTRIBUTING.md)

<img src="docs/images/web-chat.webp" width="900" alt="Kite in a browser: the chats, a group with a poll, and a thread next to it">

<img src="docs/images/iphone-chats.webp" width="19%" alt="The chat list on an iPhone"> <img src="docs/images/iphone-chat.webp" width="19%" alt="A chat with a photo and replies"> <img src="docs/images/iphone-menu.webp" width="19%" alt="A held message rises over the blurred chat, with reactions above and actions below"> <img src="docs/images/iphone-inbox.webp" width="19%" alt="The inbox: people first, then groups with their threads"> <img src="docs/images/iphone-thread.webp" width="19%" alt="A preview of a thread above its menu">
</div>

Matrix gives you your own server, open standards and end-to-end encryption. Kite adds an app that's a pleasure to use, with ideas from two others: chats that feel as quick and light as Telegram's, and Zulip's way of keeping many conversations in order. You swipe to reply, hold the mic to talk and pull the keyboard down with a finger, and it all talks to an ordinary Matrix homeserver.

Kite is young. Its author uses it with a [Tuwunel](https://github.com/matrix-construct/tuwunel) server, and most tests run against Synapse. See [what's missing](#not-built-yet) before you rely on it.

Kite has its own name and artwork and isn't connected to Telegram or Zulip.

## What's different

Most of Kite is what you'd expect from a messenger. These parts aren't.

- **Full threads on the phone.** On an iPhone a thread opens as its own screen, with its own history, draft and unread count. You can write, send photos and record voice messages there as in any chat. A notification about a reply opens the thread itself.
- **Threads you can name and finish.** A thread gets a name and a "done" mark, like topics in Zulip. Matrix has neither. Names follow an open proposal, "done" is Kite's own, and there's a plan for when a standard arrives. Each thread can also have its own notifications, louder or quieter than its chat. [Format and rules](docs/THREADS.md)
- **An inbox.** One tab holds everything unread: people first, then each group with its threads. A click on a number, or a swipe, marks it as read without opening it. Next to it are the latest threads of every chat, a line for each, with a search, and every message that mentions you. A message you want to come back to turns up here at the time you choose. The arrow keys, J and K move through both lists. The idea is Zulip's, the code isn't.
- **One finger gets you around.** On a phone, a swipe moves to the next folder, and after the last folder to the next section. The inbox, calls, shared media and the emoji panel work the same way. A swipe from the edge of a chat shows its buttons.
- **Voice and text in one message.** Kite writes out a recording while you speak and sends both together, with the time of every word. Other apps see a voice message with a caption.
- **AI that stays on the device.** Speech recognition runs on all three platforms. On iPhone and Mac a small language model suggests names for threads. Nothing you say or write leaves the device for either.
- **Moving messages.** Take messages, and the replies in their threads, to another chat or thread. Matrix can't do that, so Kite sends copies that say who wrote them and deletes the originals.
- **Push that tells nobody anything.** Apple and the push server only get an event id. The iPhone fetches the message, decrypts it and fills in the words.
- **Answers without opening it.** Reply to a notification on the iPhone or the Mac, or mark the message as read there. A reply that can't go out is kept and never sent twice.
- **It comes back by itself.** iOS sometimes closes a web app's databases behind its back. Kite opens them again while you go on reading. If that fails, it saves what you were typing and starts again in the same chat, in about a third of a second.

[How it works](docs/HOW-IT-WORKS.md) explains the engineering, and [What Kite adds to Matrix](docs/MATRIX.md) lists every custom field with what other apps make of it.

<img src="docs/images/web-inbox-dark.webp" alt="The inbox in dark mode, with a group's threads, the group itself and one thread open">

## Everything else

- **Messages.** Replies, edits, reactions, forwards, pins, formatting, spoilers, mentions, polls, drafts that follow you to your other devices, scheduled messages, reminders, read receipts, and a search that also covers encrypted chats.
- **Media.** Photos, albums as one message like in Element X, sharing from other iPhone apps, an editor to cut, turn and draw on a photo, video, files, voice messages, round video messages, stickers, custom emoji, saved GIFs, and fixed or live location.
- **Chats.** Direct chats, groups, channels, spaces shown as folder tabs, your own folders, both in the order you drag them into, archive, pinning, notifications for all messages, only mentions or nothing, Saved Messages, and a preview that doesn't mark anything as read.
- **Group admin.** Roles, permissions, bans, invite links and auto-delete.
- **Calls.** One-to-one voice and video, group calls and screen sharing. With LiveKit on the homeserver, direct calls ring the way Element's do. Otherwise they go from device to device.
- **Security.** End-to-end encryption, emoji and QR verification, recovery key, key export and import, and a device list. The passcode lock has 6 digits, 4 digits or letters. Each account can have its own passcode. Another one can delete everything on the device, or everything but one account.
- **Accounts.** Several at once. Sign in with a password, in the browser or with a QR code from a device you already use.
- **Languages.** English and Ukrainian.
- **Screens.** On an iPhone, text is as large as you've set it for all apps. A phone shows one screen at a time, also on its side. A tablet or an unfolded iPhone Duo shows the list next to the chat. The Duo is tested only at its screen sizes, not on a real one.

## Try it

You need Node 24.15 or later, [pnpm](https://pnpm.io) and Docker. The iPhone app also needs a Mac with Xcode, and the Mac app needs Rust.

```sh
pnpm install
pnpm homeserver   # a local Synapse and LiveKit in Docker
pnpm seed         # sample people and chats
pnpm dev          # http://127.0.0.1:5180
```

Sign in to homeserver `localhost` as `demo`, `ida`, `tomas`, `noor` or `wen`. The password is `kite-dev-password`. Real accounts work too: type any homeserver on the sign-in page.

| Target | Command | Result |
| --- | --- | --- |
| Web | `pnpm build` | `dist/`, static files for any HTTPS host |
| Mac | `pnpm mac` | `src-tauri/target/release/bundle/macos/Kite.app` |
| iPhone | `pnpm ios` | Opens Xcode. Pick your team, then run |
| TestFlight | `ios/testflight.sh <team ID>` | `ios/App/build/export/App.ipa`, signed for App Store Connect |

`pnpm native` fetches the official llama.cpp build for Apple systems. The Mac and iPhone commands run it by themselves. That build has no version for the iPhone simulator, so the app only builds for real iPhones, with iOS 16.4 or later.

## Make it yours

Before you give Kite to anyone else:

- **Names and addresses** are in `src/config.ts`. Replace the homepage and the app ID. The app ID also appears in the iOS and Tauri projects.
- **The source.** If you change Kite, set `VITE_SOURCE_URL` to your repository. The About page then links to it, as the licence asks.
- **Sign-in.** `URL_SCHEME` must be the homepage's host in reverse, or Tuwunel refuses to sign the apps in. Change `VITE_HOMEPAGE`, `URL_SCHEME`, `Info.plist` and `tauri.conf.json` together. A test checks this.
- **Sharing on the iPhone** needs an app group, `group.` followed by the app ID. It's in `App.entitlements` and `Share.entitlements`, and Xcode registers it with your team.
- **iPhone push** needs your own [Sygnal](https://github.com/matrix-org/sygnal) server with an APNs key. [deploy/push](deploy/push/README.md) has the setup. Without it, the iPhone app only notifies while it's running.
- **iPhone calls** use CallKit, which simulators don't have. Test them on a real iPhone. Apple doesn't allow CallKit in the App Store in mainland China.
- **Group calls** need a homeserver with LiveKit. `dev/docker-compose.yml` shows a working setup.
- **Mac signing.** Without an identity, every build gets a new signature, and macOS asks for the Keychain password again. Set `APPLE_SIGNING_IDENTITY` to a name from `security find-identity -v -p codesigning`. To give the app to others, sign with a Developer ID and notarise it.
- **Maps** come from openfreemap.org, so opening a location tells that service roughly where it is. People can turn maps off, and `VITE_MAP_STYLE` can point at your own server.

## Not built yet

- **The iPhone's call screen while Kite is closed.** It takes an entitlement (`com.apple.developer.usernotifications.filtering`) that Apple grants on request. Until then the iPhone rings and vibrates for up to 30 seconds with a notification, and a tap on it answers.
- **Push to a closed Mac app or browser.** Both notify only while they run.
- **Android.**

Stories, bots with mini apps and payments aren't planned.

## Where things are

| Folder | Contents |
| --- | --- |
| `src/matrix` | Everything that talks to Matrix: session, sync, encryption, messages, calls |
| `src/features` | Screens |
| `src/ui` | Shared controls and motion |
| `src/speech`, `src/suggest` | Speech to text, and names for threads |
| `src/platform` | The only place that knows whether it's the web, an iPhone or a Mac |
| `ios`, `src-tauri` | Native shells, with Capacitor and Tauri. `ios/App/Notify` fills in notifications, `ios/App/Share` is Kite in the share sheet |
| `native/model` | The language model, shared by both shells |
| `native/mac` | Notifications on the Mac |
| `e2e`, `tests` | Tests in real browsers, and unit tests |
| `dev` | Local homeserver and sample data. The secrets in it are public, so never deploy it |

## Licence

GPL-3.0-or-later, see [LICENSE](LICENSE). Whoever gets the app, also as a web page, must be able to get its source.

Kite stands on other people's work, above all [matrix-js-sdk](https://github.com/matrix-org/matrix-js-sdk), Telegram's [tinyasr](https://github.com/dkaraush/tinyasr) and [llama.cpp](https://github.com/ggml-org/llama.cpp). [CREDITS.md](CREDITS.md) says what came from where.
