import { tr } from "@/i18n";
import type { MatrixEvent, Room } from "matrix-js-sdk";
import { useEffect, useState } from "react";
import { useClient } from "@/matrix/client";
import { summarize, truncate } from "@/matrix/events";
import { moveMessages, type MoveTarget } from "@/matrix/move";
import { useChats, type Chat } from "@/matrix/rooms";
import { loadThreads, useThreads } from "@/matrix/threads";
import { isTouch } from "@/platform";
import { useLayout } from "@/ui/hooks";
import { Avatar, Button, Row, SearchField, Section, ToggleRow } from "@/ui/kit";
import { Sheet, SheetPage, useSteps } from "@/ui/Sheet";
import { closeModal, errorText, toast, useUi } from "@/ui/store";
import { plural } from "@/ui/time";
import { matches } from "./people";

/** First the chat, then the place in it, then a look at what will happen. */
export function MoveDialog({ room, events, fromThread }: { room: Room; events: MatrixEvent[]; fromThread: string | null }) {
  const nav = useSteps<"chat" | "place" | "confirm">("chat");
  const [chat, setChat] = useState<Chat | null>(null);
  const [place, setPlace] = useState<{ thread: MoveTarget["thread"]; label: string } | null>(null);
  return (
    <Sheet dir={nav.dir}>
      {nav.step === "chat" || !chat ? <ChatPage room={room} count={events.length} onPick={(c) => (setChat(c), nav.go("place"))} />
        : nav.step === "place" || !place ? <PlacePage chat={chat} room={room} events={events} fromThread={fromThread} onBack={nav.back} onPick={(thread, label) => (setPlace({ thread, label }), nav.go("confirm"))} />
        : <ConfirmPage room={room} events={events} fromThread={fromThread} chat={chat} place={place} onBack={nav.back} />}
    </Sheet>
  );
}

function ChatPage({ room, count, onPick }: { room: Room; count: number; onPick: (c: Chat) => void }) {
  const client = useClient();
  const { chats, order } = useChats();
  const [q, setQ] = useState("");
  const here = chats.get(room.roomId);
  const list = order.map((id) => chats.get(id)!).filter((c) => c.roomId !== room.roomId && c.kind !== "space" && c.membership === "join" && matches(q, c.name, c.peerId) && client.getRoom(c.roomId)?.maySendMessage());
  const row = (c: Chat, subtitle?: string) => <Row key={c.roomId} leading={<Avatar id={c.peerId ?? c.roomId} name={c.name} mxc={c.avatarMxc} kind={c.kind === "saved" ? "saved" : undefined} size={42} />} title={c.name} subtitle={subtitle} chevron onClick={() => onPick(c)} />;
  return (
    <SheetPage title={tr`Move ${plural(count, "message")}`} top={<SearchField value={q} onChange={setQ} autoFocus={!isTouch} placeholder={tr`Search`} />}>
      {here && matches(q, here.name) && <Section>{row(here, tr`This chat`)}</Section>}
      {list.length > 0 && <Section title={tr`Other chats`}>{list.map((c) => row(c))}</Section>}
    </SheetPage>
  );
}

function PlacePage({ chat, room, events, fromThread, onBack, onPick }: { chat: Chat; room: Room; events: MatrixEvent[]; fromThread: string | null; onBack: () => void; onPick: (thread: MoveTarget["thread"], label: string) => void }) {
  const target = useClient().getRoom(chat.roomId)!;
  const { items } = useThreads(chat.roomId);
  useEffect(() => void loadThreads(chat.roomId), [chat.roomId]);
  const here = chat.roomId === room.roomId;
  const moving = new Set(events.map((e) => e.getId()));
  const threads = items.filter((t) => t.id !== fromThread && !moving.has(t.id));
  return (
    <SheetPage title={chat.name} onBack={onBack}>
      <Section>
        {(!here || fromThread) && <Row icon="chat" accent title={tr`The chat itself`} subtitle={tr`Outside any thread`} onClick={() => onPick(null, tr`the chat itself`)} />}
        {(events.length > 1 || !here) && <Row icon="threads" accent title={tr`A new thread`} subtitle={tr`The first message starts it`} onClick={() => onPick("new", tr`a new thread`)} />}
      </Section>
      {threads.length > 0 && <Section title={tr`Threads`}>{threads.map((t) => <Row key={t.id} icon="threads" title={t.name || truncate(summarize(t.root, target), 90)} subtitle={plural(t.count, "reply", "replies")} onClick={() => onPick(t.id, tr`the thread “${t.name || truncate(summarize(t.root, target), 50)}”`)} />)}</Section>}
      {!threads.length && here && !fromThread && events.length < 2 && <p className="muted center">{tr`This chat has no other threads. Pick several messages to put them in a new one, or choose another chat.`}</p>}
    </SheetPage>
  );
}

function ConfirmPage({ room, events, fromThread, chat, place, onBack }: { room: Room; events: MatrixEvent[]; fromThread: string | null; chat: Chat; place: { thread: MoveTarget["thread"]; label: string }; onBack: () => void }) {
  const [note, setNote] = useState(true);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const compact = useLayout() === "compact";
  const here = chat.roomId === room.roomId;
  const exposed = room.hasEncryptionStateEvent() && !chat.encrypted;
  const run = async () => {
    setProgress(tr`Moving…`);
    setError(null);
    try {
      const { first, thread } = await moveMessages(room, events, { roomId: chat.roomId, thread: place.thread }, { fromThread, note, onProgress: (n, of) => setProgress(of > 1 ? tr`Moved ${n} of ${of}` : tr`Moving…`) });
      useUi.setState({ selection: null });
      closeModal();
      toast("Moved");
      const ui = useUi.getState();
      if (!thread) return ui.openRoom(chat.roomId, first);
      if (!compact || ui.roomId) ui.openRoom(chat.roomId);
      useUi.setState({ info: [{ type: "thread", roomId: chat.roomId, threadId: thread }] });
    } catch (e) {
      setError(errorText(e));
      setProgress(null);
    }
  };
  return (
    <SheetPage title={tr`Move here?`} onBack={progress ? undefined : onBack} action={<Button busy={!!progress} onClick={() => void run()}>{tr`Move`}</Button>}>
      <Section>
        <Row icon="move" title={tr`${plural(events.length, "message")} to ${place.label}`} subtitle={here ? tr`In this chat` : tr`In ${chat.name}`} />
        <Row icon="user" title={tr`Sent again by you`} subtitle={tr`They show who wrote them and when, but they come after the messages that are there now.`} />
        <Row icon="threads" title={tr`Replies in their threads come along`} subtitle={tr`Reactions don't.`} />
        {exposed && <Row icon="alert" danger title={tr`That chat isn't encrypted`} subtitle={tr`These messages are encrypted now. After the move the server can read them.`} />}
      </Section>
      <Section><ToggleRow title={tr`Leave a note`} subtitle={tr`Says here that they were moved, with a link`} checked={note} onChange={setNote} /></Section>
      {progress && <p className="muted center" role="status">{progress}</p>}
      {error && <p className="error-text center" role="alert">{error}</p>}
    </SheetPage>
  );
}
