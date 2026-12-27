/*
 * Where the down button goes. The rules and their tests come from Telegram for iOS
 * (ChatHistoryEndScrollTests.swift, `chatHistoryEndScrollLandsAtNewestMessageTop`), GNU GPL v2 or later.
 * https://github.com/TelegramMessenger/Telegram-iOS
 */
export interface Band { top: number; bottom: number }

/**
 * A newest message that's taller than the space for it is read from its start, so the first tap lands there.
 * Once any of it is on screen, a tap goes to the very end. Without `message`, it isn't loaded yet.
 */
export function landsAtStart(message: { top: number; height: number } | null, visible: Band): boolean {
  if (!message) return true;
  if (message.height <= visible.bottom - visible.top) return false;
  return message.top >= visible.bottom - 1;
}
