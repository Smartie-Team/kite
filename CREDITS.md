# What came from where

Kite is under the GNU General Public License, version 3 or later. These parts come from other projects.

## Code in this repository

| Part | From | Licence |
| --- | --- | --- |
| `src/features/chat/flight.ts`, timing of the send animation | [Telegram for iOS](https://github.com/TelegramMessenger/Telegram-iOS), `ChatMessageTransitionNode.swift` | GPL 2.0 or later |
| `src/ui/revealMotion.ts`, `src/ui/spring.ts`, motion of swiped rows | Telegram for iOS, `ItemListRevealMotion.swift` and `ItemListRevealSpring` | GPL 2.0 or later |
| `src/ui/Pager.tsx`, `landsOnNext` and `edgeOf` in `src/ui/gestures.ts`, moving between folders and sections with a finger | Telegram for iOS, `ChatListControllerNode.swift`, `TabBarController.swift`, `PeerInfoPaneContainerNode.swift` and `HorizontalTabsComponent.swift` | GPL 2.0 or later |
| `useContextTrigger` in `src/ui/hooks.ts`, the times and the shrinking of a long press | Telegram for iOS, `ContextGesture.swift` and `ContextControllerSourceNode.swift` | GPL 2.0 or later |
| `src/ui/tabLens.ts`, the mark that follows a finger along the bottom bar | Telegram for iOS, `TabBarComponent.swift` | GPL 2.0 or later |
| `src/features/chat/endScroll.ts` and its tests, where the down button goes | Telegram for iOS, `ChatHistoryEndScrollTests.swift` | GPL 2.0 or later |
| `src/ui/restingSheet.ts`, when the attachment sheet grows, goes back or closes | Telegram for iOS, `AttachmentContainer.swift` | GPL 2.0 or later |
| `src/features/attach/PhotoGrid.tsx`, choosing photos by sliding over them | Telegram for iOS, `MediaPickerScreen.swift` | GPL 2.0 or later |
| `public/speech/*.wasm`, speech recognition | [tinyasr](https://github.com/dkaraush/tinyasr) by Telegram, unchanged builds. [Commit and build script](public/speech/README.md) | GPL 3.0 or later |

A few rules, such as when a phone counts as wide enough for two columns, were read in Telegram's source and written anew. The comments say where. The inbox follows an idea from [Zulip](https://zulip.com), and naming threads after the page they link to is an idea from [T3 Code](https://github.com/pingdotgg/t3code). Neither brought any code.

## Fetched at build time

| Part | From | Licence |
| --- | --- | --- |
| llama.cpp, in the iPhone and Mac apps | [ggml-org](https://github.com/ggml-org/llama.cpp) | [MIT](public/model/README.md) |
| JavaScript libraries | npm. The build writes all their notices to `licences.md`, and the app shows them under Settings, About | MIT, Apache 2.0, BSD, ISC, MPL 2.0 |
| Rust crates in the Mac app | crates.io, see `src-tauri/Cargo.lock` | See each crate |

## Downloaded by the person using it

| Part | From | Licence |
| --- | --- | --- |
| Speech models | [TinyASR on Hugging Face](https://huggingface.co/TelegramMessenger/TinyASR), trained mostly on YODAS v3 (CC BY 3.0) | GPL 3.0 or later |
| Speech detection | [Silero VAD](https://github.com/snakers4/silero-vad) | MIT |
| Language model | [Gemma 4 E2B](https://huggingface.co/ggml-org/gemma-4-E2B-it-GGUF) by Google | Apache 2.0 |

Telegram, Zulip, Element, Gemma and the other names belong to their owners. None of them has anything to do with Kite.
