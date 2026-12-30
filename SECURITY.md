# Security

## Report a problem

Please don't open a public issue. Use "Report a vulnerability" on the repository's Security tab, which only the maintainers can read. Say what an attacker could do and how to reproduce it.

Only the newest version gets fixes.

## What to expect from Kite

- The encryption itself isn't Kite's. It's [vodozemac](https://github.com/matrix-org/vodozemac), through matrix-js-sdk. There's one exception. The iPhone's notification extension has its own small reader for encrypted messages, `ios/App/Notify/Megolm.swift`. It can only read.
- On iPhone and Mac, access tokens and the key to the encryption database are in the Keychain. **Browsers have nothing like it, so there they're in `localStorage`**, where any script on the same origin could read them. Give Kite an origin of its own.
- Encrypted chats, and pictures from them, are on the device as the server sent them, encrypted. Drafts, the text of scheduled messages and what the search has read are encrypted with a key from the Keychain. **Unencrypted chats, names and settings are in the open** in Kite's files, protected only by the device itself.
- **The passcode locks the screen. It doesn't encrypt anything**, so a long one doesn't make the files on a Mac or in a browser any safer. Kite keeps only a salted hash (PBKDF2, 310,000 rounds). After five wrong passcodes it makes you wait, from 30 seconds up to an hour, also after a restart.
- A passcode that deletes everything takes the keys first, then the files. It tells the servers to end the sessions too, but it can't without a network. Then remove the device yourself, from another one. It can't reach backups, screenshots, what you saved from Kite, or calls in the Phone app's list. After too many wrong attempts it has to wait like any other passcode.
- Face ID doesn't go through a passcode, so it can't delete anything. If someone could hold the phone in front of your face, leave it off.
- Built pages have a content security policy that only lets Kite's own scripts run.
- With push set up and previews on, the iPhone app keeps recent message keys in the Keychain for the notification extension. Turning previews off or setting a passcode stops that text from being shown.
- [What Kite adds to Matrix](docs/MATRIX.md) says which of Kite's own fields a server can see, and which claims in them nobody can check.
