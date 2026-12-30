# How Kite works

One TypeScript app runs everywhere. On the web it's a page, on the iPhone [Capacitor](https://capacitorjs.com) puts it into a native app, and on the Mac [Tauri](https://tauri.app) does. [matrix-js-sdk](https://github.com/matrix-org/matrix-js-sdk) talks to the server and does the encryption, in Rust compiled to WebAssembly.

```mermaid
flowchart LR
  UI["Screens<br>src/features"] --> M["Matrix<br>src/matrix"]
  UI --> S["Speech and names<br>src/speech, src/suggest"]
  M --> SDK["matrix-js-sdk"]
  SDK --> HS["Your homeserver"]
  M --> P["src/platform"]
  S --> P
  P --> IOS["Swift<br>iPhone"]
  P --> MAC["Rust<br>Mac"]
  HS -- "event id only" --> G["Sygnal, Apple"]
  G --> N["Notification extension<br>ios/App/Notify"]
  N -- "fetches and decrypts" --> HS
```

This page is about the parts that took some finding out. If you're building a web app that should feel native, or a Matrix client, some of it may save you a week.

## Staying connected

Matrix apps wait for news with one long request, `/sync`. Two things break that on a phone.

**The connection dies quietly.** When a phone goes from Wi-Fi to mobile data, or a VPN reconnects, the old connection never answers and never fails. The SDK waits almost two minutes. [`poll.ts`](../src/matrix/poll.ts) sits between the SDK and `fetch`. When the network changes, the app returns to the screen an answer is 12 seconds late, or a message it has just sent doesn't come back within three, it drops the request and asks again with `timeout=0`. The server has to answer that at once, so silence now means something. It repeats after 15, 30 and 60 seconds. The SDK notices nothing. In the iPhone app, Swift watches the network and tells the page.

**The databases close.** iOS ends WebKit's network process when memory runs short. All IndexedDB connections go with it, and the SDK holds on to the dead ones. The app looks fine and gets nothing it can read. A new connection opens within a millisecond, so [`lastingDb.ts`](../src/lastingDb.ts) opens one and passes everything on to it. The SDK never learns that anything happened.

It's worse than that. The keys to new messages arrive in the answer to `/sync`, and the next `/sync` tells the server to forget them. An app that can't store keys but keeps asking loses them forever. So [`recover.ts`](../src/matrix/recover.ts) stops asking first. Then it waits for a call or recording to end, puts unsent text back into the draft and reloads the page. You end up in the same chat, and a message sent while the process was dead shows up about 0.3 seconds later.

**Kite believed it was up to date.** The SDK calls itself "syncing" until something fails. If it gets an answer and then waits for a database that never replies, nothing fails: no news arrive, and the title says "online". We fixed several causes of this one by one, and it kept coming back, because nothing looked at whether news got all the way through. Now [`rounds.ts`](../src/matrix/rounds.ts) does. One round is the question, the answer, and the SDK being done with it. Kite only calls itself up to date after a full round since it came to the front. Until then the list, the chat and the thread say "updating…".

The watchdog goes by the same rounds. It starts Kite again when one answer takes more than 45 seconds, or 10 seconds after coming back if the answer was already there before the phone froze the app. It counts the time Kite was awake. It used to start from zero after every sleep, so someone who looked for a minute at a time could wait for hours. A silent network is no reason to start again: an earlier version did that whenever a VPN reconnected. When any other request gets through while a check hangs, Kite asks again at once.

Saving the chats no longer holds up the news. The SDK waited for it, and if iOS cut off a save, it waited forever. Settings > About has a log of the last rounds that you can copy into a report. It has times in it and nothing about chats or people.

A closed database doesn't always say so. So each time you come back, Kite reads a little from both, and starts again if one of them fails or stays silent for eight seconds. It also has to start again when a database closes in the middle of storing new keys, because nobody knows what was stored. A restart waits until you haven't touched the screen for a second and a half, ten seconds at most, and About shows when the last one was and why. On the iPhone a picture of the screen covers the restart, and the same chat or thread opens again.

What you've read counts as read at once. The server repeats the new number only in its next answer, and after a while in the background that can take long. [`receipts.ts`](../src/matrix/receipts.ts) lowers the number itself and writes each receipt down until the server has it.

## Push that says what was written

The homeserver gives the push server an event id and a chat id, nothing else, so neither it nor Apple learns who wrote or what. But then the notification can only say "New message".

iOS lets a small extension change a notification before it's shown. It runs without the app, and it can't open the web view's database, where the encryption keys are. So Kite leaves it what it needs in the Keychain ([`pushText.ts`](../src/matrix/pushText.ts)): the names of chats, and the newest message keys. The extension ([`ios/App/Notify`](../ios/App/Notify)) fetches the event and decrypts it with about a hundred lines of Swift that can only read.

The number on the icon counts for every account, though only one runs at a time. Each account's last known number is in the Keychain, and the extension updates it when a push for that account arrives ([`counts.ts`](../src/matrix/counts.ts)). When something is read on another device, the push brings only the new number and not whose it is. Kite then works it out from what it has just heard from its own server, and with more than two accounts it leaves the numbers alone until someone opens the account.

When the message is a call ([`IncomingCall.swift`](../ios/App/Notify/IncomingCall.swift)), the extension turns the notification into a ringing one. It plays the iPhone's ringtone and vibrates for up to 30 seconds, and a tap answers. This works in encrypted chats without telling the server anything new. If iOS wakes Kite in the meantime, the call screen takes over and the notification goes quiet. If Kite stays closed, the notification rings on for its 30 seconds even when the caller gives up earlier.

The iPhone's call screen only rings ([`CallCentre.swift`](../ios/App/App/CallCentre.swift)). It closes a second after someone answers there, and calls made from Kite never show it. While that screen has a call going, iOS keeps the sound for the app's own process. The call runs in WebKit's processes, which then get picture but no sound. The price is that the lock screen has no buttons to mute or end a call. Element X does the same for its web calls.

- It never renews the access token. Doing that behind the app's back would sign you out.
- In an encrypted chat it ignores plain messages, because only the server could have made those up.
- It checks that a message belongs to the chat it claims to be from.
- It sets the number on the app icon: the server's count from the push, plus what only Kite counts, such as invitations and threads it keeps unread.
- It notes which thread the message is in, so a tap opens that thread. Without it, the app asks the server when you tap.
- When anything goes wrong, "New message" stays. That happens when the server can't be reached or the sender changed keys while Kite was closed.

## Answering on a notification

"Reply" and "Mark as read" work without opening Kite. The hard part is that only the web page can encrypt, and iOS may have thrown it away, or may stop it halfway.

So the app keeps every answer in the Keychain until the page says it's done ([`Answers.swift`](../ios/App/App/Answers.swift), [`answers.ts`](../src/matrix/answers.ts)). It asks iOS for time, starts the page if there is none, and calls into it until the answer is gone or about 25 seconds are over. If a reply is still there, a notification says that it waits. The next time Kite opens, it goes out.

- **Never twice.** A reply always has the same transaction id, so the server takes it once, however often the page tries.
- **Never late.** A reply that is older than ten minutes becomes a draft in its chat.
- **Up to there, no further.** "Mark as read" stops at the message the notification was about.
- **Not with a passcode.** Then notifications have no buttons, because whoever picks up the phone mustn't write in your name.

The Mac app keeps the answers itself, as its page is always there. Browsers only offer "Mark as read".

## Sharing from other iPhone apps

Kite's part in the share sheet ([`ios/App/Share`](../ios/App/Share)) is small on purpose. It can't read the chats or the keys, which belong to the page. It copies what was shared into a folder that both can read, turns HEIC photos into JPEG, and opens Kite. There you pick the chats and add a caption.

The files can't be read while the phone is locked. Kite takes them once and deletes the folder. What nobody took within an hour is never shown, and goes the next time.

## Speech to text

[tinyasr](https://github.com/dkaraush/tinyasr), Telegram's recogniser, runs as WebAssembly in a worker. It's the same on all three platforms and needs a model of 30 to 40 MB per group of languages. It works while you speak, and on voice messages you receive.

Kite listens for the language as well, and in doubt prefers the ones you use. Models take about 100 MB of memory, so they go when nobody has used them for a while. To move to newer models, change `src/speech/models.ts` and the files in `public/speech` together.

A recording must not depend on any of this. It starts as soon as the microphone opens, and the live words come from a separate copy of the sound. If iOS holds that copy back, Kite writes out the finished recording instead. Live speech goes ahead of a voice message that's being written out, which then starts again. The text field stays in place under the recorder, because iOS closes the keyboard when a focused field goes away.

## Names for threads

On iPhone and Mac, [llama.cpp](https://github.com/ggml-org/llama.cpp) runs Gemma 4 E2B on the graphics chip. It's a 2.8 GB download that people start themselves.

A model this small needs a lot of help. We tried the wording on made-up threads, and this mattered most ([`prompts.ts`](../src/suggest/prompts.ts)):

- Examples in the language of the thread, not in English.
- The first message with two replies, for threads that start with "Look what came". One of the examples has a reply that leads away from the subject. Without it, the names were about the last reply.
- The title of the page when a thread starts with a link. Without it, the names were about the first reply. The homeserver looks the title up, and only where link previews are on. [T3 Code](https://github.com/pingdotgg/t3code) gave us the idea.
- A fixed form for the answer.
- Rejecting words that are half Cyrillic and half Latin. Small models slip from one into the other.

In our tries with Ukrainian threads, Gemma 3 1B got the grammar and the subject wrong more often. Gemma 3 270M, Qwen3 0.6B and Qwen3 1.7B did worse still. The model's address and fingerprint are in `native/model/Sources/KiteModel/KiteModel.m`.

## Feeling native

A web view can feel like an app. It mostly takes doing things earlier and moving things the way iOS does.

- **Chats are ready before you open them.** [`warm.ts`](../src/matrix/warm.ts) quietly loads the top of the list. Decrypting starts when the finger touches the chat, about a tenth of a second before it opens.
- **Changes show at once.** A pin, a mute or a chat you leave changes on screen right away, and goes back if the server refuses ([`hopes.ts`](../src/matrix/hopes.ts)).
- **The history is upside down.** The list is a `column-reverse` box, so its scroll position counts from the newest message. Older messages can load above without moving what you read.
- **The keyboard follows the finger.** Swift watches the keyboard's real position on every frame and tells the page ([`KeyboardFollower.swift`](../ios/App/App/KeyboardFollower.swift)).
- **Sent messages fly.** The text rises out of the field into its place. The timing is Telegram's ([`flight.ts`](../src/features/chat/flight.ts)).
- **Held things rise.** A copy of the message lifts over the blurred chat, with its menu. You can slide onto an item without letting go ([`Lifted.tsx`](../src/ui/Lifted.tsx)).
- **It remembers where you were.** iOS throws apps away. Within an hour, Kite reopens the same chat at the same message ([`background.ts`](../src/background.ts)).

## Swiping between pages

[`Pager.tsx`](../src/ui/Pager.tsx) puts pages side by side, and pagers lie inside one another. The folders are one, and the sections around them are another. The innermost pager sees a movement first. If it has a page on that side, it takes the finger and marks the event, and everything around it stays still. If it has none, the next one out gets its turn. That's how the last folder leads to the inbox.

A chat's own buttons need a sideways finger too. They get a sixth of the width at each edge, and the pages get the middle. Both rules are Telegram's, and so is the choice of page when you let go: a moving finger decides by its direction, a resting one by whether it's past the middle.

If you swipe again while a page is still sliding away, your finger lands on the old page but means the new one. So the outer pager passes it on to the pagers inside the page that comes in.

A screen with 120 pictures a second leaves 8 milliseconds for each. WebKit normally draws pages at 60, so the iPhone app turns that limit off ([`KitePlugin.swift`](../ios/App/App/KitePlugin.swift)). The switch isn't public and Apple doesn't accept apps that use such things, so `ios/testflight.sh` leaves it out. In those builds the page still works out 60 steps a second while a finger moves something, but hands each one to the system as a short movement, so that it can draw the pictures in between ([`follow.ts`](../src/ui/follow.ts)). When you let go, Kite works out the rest of the flight and hands it to the system, which plays it even while the page is busy. The buttons behind a row are only made once you pull it, and neither the page that leaves nor the list under an open chat is marked `inert`, because that reaches every element in it and took four frames with 150 chats ([`away.ts`](../src/ui/away.ts)).

The row of folders scrolls along with your finger. Kite sets that position itself, because the browser's `scrollIntoView` scrolls everything around the row too, and once moved the whole screen aside by a third. For the same reason, whatever holds screens or pages has `overflow: clip` and not `hidden`, which can still be scrolled. Otherwise a thread with something unread doesn't slide in, because going to its first unread message pulls the whole app over.

The mark in the bar at the bottom follows a finger as well ([`tabLens.ts`](../src/ui/tabLens.ts)). Slide along the bar and let go over the section you want.

## Leaving your music alone

Left to itself, WebKit holds on to the iPhone's sound after the first voice message and takes it from the music each time the app opens. [`audioSession.ts`](../src/audioSession.ts) sets the page to play along with other apps, and only takes the sound while you listen, record or call. The sound of a new message doesn't go through the page at all, but through the system's player for short sounds. Messages that waited until you opened the app make no sound.

## Photos from the library

On the iPhone the paperclip opens your photo library inside Kite, as in Telegram, instead of the system's picker. The sheet and the grid are web, the pictures come from Swift.

- `ios/App/App/PhotoLibrary.swift` lists the library through PhotoKit, 120 photos at a time, and serves pictures at `kite-photo://library/?id=…&side=…`. The page uses them as ordinary images, so nothing goes through the JavaScript bridge, and WebKit drops what scrolled away.
- Only the rows near the screen exist in the page (`src/features/attach/PhotoGrid.tsx`). A test scrolls through 60,000 photos.
- Originals stay in the library until their turn to be sent. A photo or video then leaves as JPEG or H.264 without the place it was taken. "Send as a file" sends it untouched, place included.
- Nothing is uploaded before you press send. Without access to the library the system's picker still works, because it needs none.

`e2e/ios.ts` makes a page believe it runs in the iPhone app, with a made-up library, so all of this except the Swift part is tested in a browser.

The pencil opens an editor for cutting, turning and drawing, on every platform. It draws on a copy (`src/features/attach/PhotoEditor.tsx`), and what's sent is a new file without the details of the original.

Photos can be sent later as well: hold the send button. The upload happens at once, and the server sends the message at the chosen time.

The first cell shows what the camera sees, as in Telegram. It only does so where iOS already lets Kite use the camera, so opening the sheet never brings up a question. It stops when the sheet closes, when a photo covers it, and during calls.

## Opening where you stopped reading

A chat with unread messages opens at the first of them. That's easy while the last message you read is on the device. After a long time away it isn't: the server sends only the newest messages of each chat and leaves a gap.

Then Kite asks the server for the messages around your read receipt and starts there. If the receipt is on a reply in a thread, it takes the last message of the chat before it. The rest loads as you scroll down, and nothing counts as read before you've seen it. If the server doesn't answer within six seconds, the chat opens at its end.

The same rule holds when you come back to a chat or thread you had left open. If you were at the end, it opens at the first message that came while you were away, and the rest stays unread until you scroll to it. What you see meanwhile counts as read on this device at once, but Kite sends the receipt only after the server has answered, because Tuwunel forgets the whole count of a thread with any receipt, also one on an old reply.

In threads the place and the number come from your read receipt and not from the server's count. If the receipt is on a reply this device doesn't have, Kite loads the thread back to it first.

A line of text marks the place, as in Telegram, and stays while the chat is open. Messages you haven't seen also have a blue line at the edge, as in Zulip. It fades over two seconds once a message has been on the screen, so you can see how far you got. The code is in [`Timeline.tsx`](../src/features/chat/Timeline.tsx) and [`timelineModel.ts`](../src/features/chat/timelineModel.ts).

## Messages kept on the device

The SDK keeps about the last 50 events of each chat on the device. [`offline.ts`](../src/matrix/offline.ts) keeps up to 600: everything you've loaded, and at least 120 for the twelve chats at the top of the list. They're stored as the server sent them, so encrypted messages stay encrypted. What someone deletes goes from there too, and signing out removes all of it.

Older messages come from this copy first. That matters most in chats where people talk in threads. The server sends every reply along with the messages of the chat itself, so a page of 40 can hold nothing to show, and Kite used to ask for one page after another while the chat stayed empty. Beyond the copy it now asks for 100 at a time.

Without a network the copy is all there is. The SDK continues from there with a marker instead of the server's own bookmark. Once the network is back, Kite asks the server for the place next to the last message shown and goes on without a hole. If you were away so long that the server left a gap, the copy starts again from the newer side, since two parts with something missing in between would look like one conversation.

## Searching encrypted chats

A server can't look into encrypted messages, so Kite searches them itself ([`searchIndex.ts`](../src/matrix/searchIndex.ts)). It begins with what the device has. While you wait for more results it reads further back, all chats at the same pace, and says how far it got. A chat is read once. What was read is kept as text, up to 20,000 messages per chat, encrypted with the same key as drafts.

[`searchBook.ts`](../src/matrix/searchBook.ts) has the rules. Edits replace the old words also when the edit was read first, deleted messages go out of the text, a gap in the chat gets filled in later, and messages without a key wait for it.

The server does get the words you type. The same search field also looks for people, public chats and messages in chats without encryption, and only the server can answer that.

## Messages that are on their way

iOS can stop an app at any moment, also while it sends something. After a start the SDK takes everything that was on its way for failed, even what had arrived, and while anything in a chat has failed it refuses to send whatever comes next, down to a reaction. [`unsent.ts`](../src/matrix/unsent.ts) and [`sdkFixes.ts`](../src/matrix/sdkFixes.ts) change that:

- What the server already has is taken off the list.
- What failed because of the network or a restart goes out by itself for half an hour, under the same transaction, so nobody gets it twice.
- What the server refused stays with "Not sent. Tap to retry", and only that message. Others go out as usual.

## Settings on all devices

[`settingsSync.ts`](../src/matrix/settingsSync.ts) keeps personal settings in the account's data on the server, see [MATRIX.md](MATRIX.md). A change without a network waits on the device and goes out later. The first time, a device brings along what someone had changed on it, unless another device has already set it. Every value from the server is checked before Kite uses it.

## Reminders

"Remind me" writes down which message and when, in the account's data ([`reminders.ts`](../src/matrix/reminders.ts)). So every device has the same list, and ticking one off anywhere takes it away everywhere. The server learns the ids and the time, not the words.

An iPhone gets all coming reminders in advance and shows them by itself, also with Kite closed. If you change a reminder on another device, the iPhone hears of it the next time Kite runs there. On the Mac and in a browser Kite has to be running. A reminder you've missed waits at the top of the inbox.

The iPhone keeps the text of a coming reminder. So Kite writes it anew when the message is edited, takes it back when the message is deleted or the account leaves the device, and leaves the words out for every account while there's a passcode or message previews are off.

## Words on the screen

The source has its texts in English, as `` tr`Delete ${name}?` ``. [`uk.ts`](../src/uk.ts) has the Ukrainian ones under the same words with numbers for what changes: `Delete {0}?`. [`i18n.ts`](../src/i18n.ts) puts them together and knows that Ukrainian counts in three forms. What the apps say without the page, such as notifications, is in `uk.lproj`. A test reads the source and fails if a text has no translation, so a new language is one more file.

On an iPhone the language is chosen for Kite in the iPhone's settings, and the text size comes from there too ([`theme.ts`](../src/theme.ts)). Sizes in the styles are multiplied by `--ui`, and bars grow less than lists do.

## Drafts on all devices

Matrix has no place for text that isn't sent yet. Kite's own data on the server would do, but the server could read it. So [`draftSync.ts`](../src/matrix/draftSync.ts) sends a draft from one of your devices straight to the others, encrypted for each of them. It goes out when you leave a chat, put the app away or stop writing for four seconds. Only devices you've verified get drafts, and Kite only takes them from those. The later change wins, but never over something you're writing at that moment.

A device you sign in on later doesn't get older drafts, because no device kept them for it.

Drafts are encrypted on the device as well ([`sealed.ts`](../src/sealed.ts)), and so is the text of scheduled messages. The key is in the Keychain.

## Not losing the keys

Whoever loses the keys to their encrypted messages loses the messages. So Kite treats everything that can replace or delete a key as dangerous ([`crypto.ts`](../src/matrix/crypto.ts), [`session.ts`](../src/matrix/session.ts)):

- **A new recovery key** needs a device that can open the backup and has all of the account's own keys. Kite asks the server for both each time, because the SDK remembers "no backup" after a failed request and would then delete a good one. Without an answer there's no new key.
- **A recovery key is only shown once it works.** The server stores it in several steps. Kite reads everything back and opens it with the new key first. If it was closed in between, the next start finishes the job with the same key. The key stays in the Keychain until you say you've saved it.
- **An old account can have a backup and no identity.** Setting it up like a new one would delete the backup. Kite asks for the recovery key.
- **Signing in again** can give you a new device on the server. The message keys of the last one stay until the new one has taken them over.
- **Signing out** waits until your newest keys are in the backup, for up to 20 seconds, and tells you if some aren't or if there's no recovery key.
- **When the server ends the session**, Kite keeps the keys if you can sign in again. With a sign-in page (OAuth) it can't tell a failed renewal from a device you've removed, so it keeps them there too. Remove the account on the sign-in screen if you don't want that.
- **With no storage left**, Kite stops taking in messages. Otherwise the server would think that the new keys had arrived, and forget them.

## Passcodes

Telegram has one passcode for all accounts. Kite can have several ([`lock.ts`](../src/lock.ts)), and what you enter decides what happens:

- The main one opens the account you used last.
- An account can have its own. It opens that account, whichever was open before. Switching to it inside Kite asks for it too.
- One deletes everything. The idea is GrapheneOS's duress PIN. It works wherever Kite asks for a passcode, and asks nothing back.
- One deletes everything but a single account, and becomes the ordinary passcode from then on.

All of them have the same length and the same salt. So one screen can ask for any of them, and Kite computes one slow hash, not five. No two may be alike. Settings ask for the main passcode before they show which others there are. With Face ID on, you choose the account it opens. Whoever sets the first passcode goes through this step by step, and "How it works" then says what opens what.

Expect a machine to be guessing. So a wrong attempt is written down before Kite compares it, and closing the app at the right moment doesn't make it free. The wait goes by the time since the device started, as in Telegram, so changing the date doesn't shorten it. A browser has no such clock. Entering the passcode of one account doesn't clear the count, or whoever knows it could go on guessing the main one.

Deleting ([`erase.ts`](../src/matrix/erase.ts)) has to survive someone closing the app halfway. Kite first notes what it's about to do, then deletes the keys, then the rest. A page can't delete a database it has open, so the next start finishes the work before anything else runs. It checks that everything is gone, and tries up to four times. If the account to keep isn't on the device any more, everything goes. The others were meant to, and a passcode for emergencies must never fail without a word. Only the passcode settings say that this has changed. A warning when signing out would tell a stranger that there is such a passcode.

After too many wrong attempts the deleting passcodes have to wait like the others. If they didn't, a machine could go on guessing them.

## Getting along with the SDK

matrix-js-sdk does the hard work. In a few places Kite steps in, always in a file that says why:

| File | Problem |
| --- | --- |
| [`sdkFixes.ts`](../src/matrix/sdkFixes.ts) | After a gap in the sync, everyone could end up with no rights. In a chat you've just made or joined, the SDK could send the first message unencrypted, because it hadn't heard yet that the chat is encrypted. Kite asks the server first, and sends nothing until it has an answer. And a server could attach an edit to an encrypted message, which would show the server's words as the author's |
| [`looseRelations.ts`](../src/matrix/looseRelations.ts) | A reaction to a message that isn't loaded couldn't be taken back |
| [`sdkFixes.ts`](../src/matrix/sdkFixes.ts) | For a reaction to a message that isn't on the device, the SDK asked the server for that message and took in no other news until it came, for up to a minute each |
| [`strays.ts`](../src/matrix/strays.ts) | Replies to threaded messages that don't name the thread left a chat unread forever |
| [`held.ts`](../src/matrix/held.ts) | Tuwunel stops counting unread replies in all threads of a chat when you write in the chat. Kite keeps them unread until there's a receipt or your own reply |
| [`hiddenSends.ts`](../src/matrix/hiddenSends.ts) | One failed reaction blocked everything sent after it |

## Tests

`pnpm test` checks the rules: what counts as unread, how thread names win, what goes into a push. `pnpm e2e` runs people in real browsers against a real homeserver. They sign up, encrypt, verify, call each other and lose their connection. Chromium and WebKit run the desktop tests, WebKit as an iPhone the others.

Most of these tests ask someone else whether Kite got it right: the server, or the person at the other end. That a button can be pressed says little. That the banned person can't write any more says enough.

`e2e/random.spec.ts` goes further. It throws dice for one afternoon with Kite: others write, edit, delete and mention, the same person reads on another phone, the connection drops, and Kite starts again. A small model (`e2e/world.ts`) works out from the server's events what's true, and after every few steps the chat list has to say exactly that. At the end, so does every chat and thread, message by message. The idea comes from the tests of Telegram's iPhone app. Three sessions are the same each time and one is new. A failure prints its number, and `SEED=123 pnpm e2e random` plays it again. `e2e/liar.spec.ts` checks the comparison itself, with a server that loses things.

Servers count differently, so the same dice also run on Tuwunel (`TUWUNEL_SEED=123 pnpm e2e tuwunel`). What they find goes into `e2e/scenes.ts` in as few steps as it takes, and every scene there runs on both servers.

The cases for read receipts (`e2e/receipts.spec.ts`) follow those of Element Web. `e2e/older.spec.ts` updates from an earlier version and needs a build of one. Its first lines say how.

What these can't show is real scrolling, the system keyboard, push and calls. Those need an iPhone in your hand.
