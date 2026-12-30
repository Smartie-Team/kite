import { tr } from "@/i18n";
import { useEffect, useMemo, useState } from "react";
import { useClient } from "@/matrix/client";
import type { Chat } from "@/matrix/rooms";
import { useSettings } from "@/settings";
import { Avatar } from "@/ui/kit";
import { closeMenu, useUi } from "@/ui/store";
import type { MessageContext } from "../chat/Message";
import { Timeline } from "../chat/Timeline";

const nothing = () => undefined;
const stop = (e: React.SyntheticEvent) => (e.preventDefault(), e.stopPropagation());

/** A look at a chat, or at one of its threads, above the menu. It scrolls, sends no read receipt, and opens when tapped. */
export function ChatPeek({ chat, thread }: { chat: Chat; thread?: { id: string; name: string; open: () => void } }) {
  const client = useClient();
  const room = client.getRoom(chat.roomId);
  const wallpaper = useSettings((s) => s.wallpaper);
  const pattern = useSettings((s) => s.wallpaperPattern);
  const ctx = useMemo<Omit<MessageContext, "jump"> | null>(
    () => room && { room, me: client.getSafeUserId(), isGroup: chat.kind === "group", isSaved: chat.kind === "saved", threadId: thread?.id ?? null, reply: nothing, edit: nothing, retry: nothing },
    [room],
  );
  // The preview comes up under the finger at once. Its messages are drawn a frame later, while it's still growing.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let timer = 0;
    const frame = requestAnimationFrame(() => (timer = window.setTimeout(() => setReady(true))));
    return () => (cancelAnimationFrame(frame), clearTimeout(timer));
  }, []);
  if (!room || !ctx) return null;
  const open = (e: React.SyntheticEvent) => {
    stop(e);
    closeMenu();
    if (thread) thread.open();
    else useUi.getState().openRoom(chat.roomId);
  };
  return (
    <div className="chat-peek" role="group" aria-label={tr`Preview of ${thread?.name ?? chat.name}`} onClickCapture={open} onDoubleClickCapture={stop} onContextMenuCapture={stop}>
      <header><Avatar id={chat.peerId ?? chat.roomId} name={chat.name} mxc={chat.avatarMxc} kind={chat.kind === "saved" ? "saved" : undefined} size={32} /><span><b dir="auto">{thread?.name ?? chat.name}</b>{thread && <small dir="auto">{chat.name}</small>}</span></header>
      <div className="chat" data-wallpaper={wallpaper} data-pattern={pattern || undefined}>
        {ready && <Timeline room={room} threadId={thread?.id ?? null} ctx={ctx} focusEventId={null} focusNonce={0} peek />}
      </div>
    </div>
  );
}
