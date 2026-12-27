# Security

## Report a problem

Please don't open a public issue. Use "Report a vulnerability" on the repository's Security tab, which only the maintainers can read. Say what an attacker could do and how to reproduce it.

Only the newest version gets fixes.

## What to expect from Kite

- The encryption itself isn't Kite's. It's [vodozemac](https://github.com/matrix-org/vodozemac), through matrix-js-sdk. There's one exception. The iPhone's notification extension has its own small reader for encrypted messages, `ios/App/Notify/Megolm.swift`. It can only read.
- On iPhone and Mac, access tokens and the key to the encryption database are in the Keychain. **Browsers have nothing like it, so there they're in `localStorage`**, where any script on the same origin could read them. Give Kite an origin of its own.
- Built pages have a content security policy that only lets Kite's own scripts run.
- With push set up and previews on, the iPhone app keeps recent message keys in the Keychain for the notification extension. Turning previews off or setting a passcode stops that text from being shown.
- [What Kite adds to Matrix](docs/MATRIX.md) says which of Kite's own fields a server can see, and which claims in them nobody can check.
