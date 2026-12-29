import type { ChatLevel } from "@/matrix/chatNotify";
import { setLevel, type Chat } from "@/matrix/rooms";
import { attempt, type MenuItem } from "@/ui/store";

export const LEVELS: Record<ChatLevel, string> = { all: "All messages", mentions: "Only mentions", none: "Nothing" };

/** What a group or a channel notifies about, for a menu. */
export function levelItems(chat: Chat): MenuItem[] {
  const said: Record<ChatLevel, string> = {
    all: "Notifies about all messages",
    // The server reads the rules, and in encrypted chats it can't see who is mentioned.
    mentions: chat.encrypted ? "Mentions here can't reach you while Kite is closed, as the server can't read them" : "Notifies about mentions only",
    none: "This chat is quiet now",
  };
  return (Object.keys(LEVELS) as ChatLevel[]).map((level) => ({ label: LEVELS[level], checked: chat.level === level, onSelect: () => attempt(() => setLevel(chat.roomId, level), said[level]) }));
}
