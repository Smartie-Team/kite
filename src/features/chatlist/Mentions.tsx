import { useEffect, useMemo } from "react";
import { tr } from "@/i18n";
import { useClient } from "@/matrix/client";
import { memberName, summarize } from "@/matrix/events";
import { useGlobalTick } from "@/matrix/hub";
import { mentionsOf, type Mention } from "@/matrix/mentions";
import { askName, useChats } from "@/matrix/rooms";
import type { ThreadItem } from "@/matrix/threads";
import { Empty, MentionBadge } from "@/ui/kit";
import { listTime } from "@/ui/time";
import { openMessage } from "../chat/navigate";

/** Every message that mentions someone, the newest first, whether it has been read or not. */
export function Mentions({ threads }: { threads: ThreadItem[] }) {
  const client = useClient();
  const chats = useChats((s) => s.chats);
  const tick = useGlobalTick();
  const all = useMemo(() => mentionsOf(client, chats.values()), [client, chats, tick]);
  const about = useMemo(() => new Map(threads.map((t) => [t.id, t])), [threads]);
  if (!all.length) return <Empty icon="at" title={tr`No mentions yet`}>{tr`When someone mentions you, the message shows here. That covers the part of each chat that's loaded on this device.`}</Empty>;
  return <div className="inbox">{all.map((m) => <MentionRow key={m.id} m={m} thread={m.threadId ? about.get(m.threadId) : undefined} />)}</div>;
}

function MentionRow({ m, thread }: { m: Mention; thread?: ThreadItem }) {
  const room = useClient().getRoom(m.roomId)!;
  const chat = useChats((s) => s.chats.get(m.roomId));
  const sender = m.event.getSender()!;
  useEffect(() => void askName(room, sender), [room, sender]);
  const name = chat?.name ?? room.name;
  const title = m.threadId ? `${name} › ${thread ? thread.name || summarize(thread.root, room) : tr`Thread`}` : name;
  return (
    <div className="mention">
      <button type="button" className="thread-row" data-unread={m.unread || undefined} onClick={() => void openMessage(m.roomId, m.id, m.threadId)}>
        <span className="thread-main">
          <span className="thread-top"><b dir="auto">{title}</b><time>{listTime(m.ts)}</time></span>
          <span className="thread-last"><span dir="auto">{chat?.kind === "dm" ? "" : `${memberName(room, sender)}: `}{summarize(m.event, room)}</span>{m.unread && <MentionBadge />}</span>
        </span>
      </button>
    </div>
  );
}
