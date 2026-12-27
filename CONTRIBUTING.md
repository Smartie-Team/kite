# Contributing

Bug reports, ideas and pull requests are welcome. For anything bigger than a fix, please open an issue first, so nobody builds something that won't fit.

## Report a bug

Say which app it is (iPhone, Mac or browser), the version from Settings, About, and which homeserver software you use. A screen recording helps with anything that moves. Remove names and messages that aren't yours to share.

## Set up

[Try it](README.md#try-it) has the commands. Then:

| Command | What it does |
| --- | --- |
| `pnpm typecheck` | Types, also of the tests |
| `pnpm test` | Unit tests, a few seconds |
| `pnpm e2e` | Real browsers against the local homeserver, about 10 minutes, without sound. `pnpm e2e inbox` runs the files with that name |
| `pnpm homeserver:oauth` | Adds a server with browser and QR sign-in. Without it those tests are skipped |
| `pnpm homeserver:tuwunel` | Adds a Tuwunel server, the same way |
| `tests/ios/run.sh` | Tests the notification extension on a Mac, without an iPhone |
| `pnpm screenshots` | Takes the README's pictures of the web app again |

`pnpm e2e` needs Playwright's browsers once: `pnpm exec playwright install chromium webkit`.

## What fits

- **Kite takes ideas from Telegram and Zulip, and looks like itself.** When you're unsure how something should behave, see what Telegram for iPhone does with chats, and Zulip with threads and the inbox.
- **Other Matrix apps must cope.** Use what the standard has. Where it has nothing, add a field that others can ignore, and describe it in [docs/MATRIX.md](docs/MATRIX.md).
- **Nothing leaves the device unasked.** No analytics, no requests to third parties without a switch and a sentence that says who sees what.
- **Test what broke.** A fix comes with a test that fails without it. Tests with "phone" in the file name run as an iPhone.
- **Real iPhones differ.** WebKit in Playwright doesn't scroll or show a keyboard like a phone. Say in the pull request what you tried on a device and what you couldn't.

## Style

Look at the code around you. Comments say why, not what, in plain English. So do the texts in the app: short sentences, no jargon, no exclamation marks.

Copying from other projects is fine if the licence goes with GPL 3.0. Keep their notices, and add a line to [CREDITS.md](CREDITS.md).

By contributing you agree that your work is under the GPL, version 3 or later.
