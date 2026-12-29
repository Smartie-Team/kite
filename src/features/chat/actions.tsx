import { EventType, type MatrixEvent, type Room } from "matrix-js-sdk";
import { useState } from "react";
import { getClient } from "@/matrix/client";
import { isInlineMedia as inlineMedia } from "./content";
import { fileNameOf, isCallEvent, memberName, plainBody, truncate } from "@/matrix/events";
import { piecesOf } from "@/matrix/gallery";
import { downloadBlob, sourceOf } from "@/matrix/media";
import { deleteMessages, pinnedIds, setPinnedMessage, toggleReaction } from "@/matrix/messages";
import { canMove } from "@/matrix/move";
import { chatLink } from "@/matrix/rooms";
import { MoveDialog } from "../compose/MoveDialog";
import { addToPersonalPack, toggleSavedGif } from "@/matrix/stickers";
import { copyImage, copyText, haptic, saveFile } from "@/platform";
import { rememberEmoji, useSettings } from "@/settings";
import { confirmDialog, promptDialog } from "@/ui/confirm";
import { Icon } from "@/ui/Icon";
import { Avatar, Button, Dialog, Row, Section } from "@/ui/kit";
import { Sheet, SheetPage } from "@/ui/Sheet";
import { attempt, closeMenu, closeModal, openMenu, openModal, toast, useUi, type MenuItem } from "@/ui/store";
import { fullTime } from "@/ui/time";
import { EmojiPicker } from "./EmojiPanel";
import { albumReactions, ReactionKey, type MessageContext } from "./Message";

function ReactionBar({ onPick, onMore }: { onPick: (key: string) => void; onMore: () => void }) {
  const recent = useSettings((s) => s.recentEmoji);
  const first = useSettings((s) => s.quickReaction);
  const quick = [...new Set([first, ...recent, "👍", "❤️", "😂", "🔥", "🎉", "😢"])].slice(0, 7);
  return (
    <div className="reaction-bar" role="group" aria-label="React">
      {quick.map((e, i) => <button key={e} type="button" className="emoji" style={{ animationDelay: `${i * 18}ms` }} aria-label={`React ${e}`} onClick={() => onPick(e)}>{e}</button>)}
      <button type="button" className="more" aria-label="More reactions" onClick={onMore}><Icon name="down" size={20} /></button>
    </div>
  );
}

export function openMessageMenu(ev: MatrixEvent, ctx: MessageContext, at: { x: number; y: number }, album: MatrixEvent[] = [ev], held?: HTMLElement): void {
  const client = getClient();
  const { room, me } = ctx;
  const state = room.currentState;
  const id = ev.getId()!;
  const c = ev.getContent();
  const own = ev.getSender() === me;
  if (ev.status === "not_sent" || ev.status === "cancelled") {
    return openMenu([
      { label: "Try again", icon: "refresh", onSelect: () => ctx.retry(ev) },
      { label: "Delete", icon: "trash", danger: true, onSelect: () => attempt(() => deleteMessages([ev])) },
    ], at, undefined, held);
  }
  if (ev.isSending()) {
    const text = plainBody(c);
    return text ? openMenu([{ label: "Copy text", icon: "copy", onSelect: () => attempt(() => copyText(text), "Copied") }], at, undefined, held) : undefined;
  }
  const failed = ev.isDecryptionFailure();
  const isText = ev.getType() === EventType.RoomMessage;
  const files = album.flatMap(piecesOf).filter((e) => !!sourceOf(e.getContent()));
  const media = isText && files.length > 0;
  const canSend = room.maySendMessage();
  const canPin = state.maySendStateEvent(EventType.RoomPinnedEvents, me);
  const pinned = pinnedIds(room).includes(id);
  const canDelete = own || state.maySendRedactionForEvent(ev, me);
  const selected = window.getSelection()?.toString();
  const from = window.getSelection()?.anchorNode?.parentElement?.closest<HTMLElement>(".message");
  const quote = from?.dataset.id === id ? selected?.trim() : undefined;
  const threaded = album.find((e) => e.getThread()) ?? ev;
  const items: MenuItem[] = [];
  const add = (cond: unknown, item: MenuItem) => cond && items.push(item);

  add(canSend && !failed, { label: "Reply", icon: "reply", onSelect: () => ctx.reply(ev) });
  add(canSend && isText && !failed && quote, { label: "Quote", icon: "quote", onSelect: () => ctx.reply(ev, quote) });
  add(!ctx.threadId && canSend && !failed && !isCallEvent(ev), { label: threaded.getThread() ? "View thread" : "Reply in thread", icon: "chat", onSelect: () => useUi.getState().pushInfo({ type: "thread", roomId: room.roomId, threadId: threaded.threadRootId ?? threaded.getId()! }) });
  add(own && canSend && isText && !failed && c.msgtype !== "m.location" && !("org.matrix.msc3245.voice" in c), { label: "Edit", icon: "edit", onSelect: () => ctx.edit(ev) });
  add(canPin && !failed, { label: pinned ? "Unpin" : "Pin", icon: pinned ? "unpin" : "pin", onSelect: () => attempt(() => setPinnedMessage(room, id, !pinned)) });
  add(isText && !failed && (selected || plainBody(c)), { label: selected ? "Copy selected text" : "Copy text", icon: "copy", onSelect: () => attempt(() => copyText(selected || plainBody(c)), "Copied") });
  add(media && c.msgtype === "m.image" && album.length === 1, { label: "Copy picture", icon: "copy", onSelect: () => attempt(() => copyImage(downloadBlob(sourceOf(c)!, { mimetype: c.info?.mimetype })), "Picture copied") });
  add(!failed, { label: "Copy link", icon: "link", onSelect: () => attempt(() => copyText(chatLink(room, id)), "Link copied") });
  add(media, { label: files.length > 1 ? "Save all" : "Save", icon: "download", onSelect: () => attempt(async () => {
    for (const e of files) {
      const ec = e.getContent();
      await saveFile(await downloadBlob(sourceOf(ec)!, { mimetype: ec.info?.mimetype }), fileNameOf(ec));
    }
  }) });
  add(ev.getType() === EventType.Sticker || (inlineMedia(ev) && c.msgtype === "m.image" && c.url), { label: "Add to stickers", icon: "sticker", onSelect: () => attempt(() => addToPersonalPack({ mxc: String(c.url), body: String(c.body ?? "sticker"), info: c.info }), "Added to your stickers") });
  add(c.info?.mimetype === "image/gif", { label: "Save GIF", icon: "star", onSelect: () => attempt(async () => toast((await toggleSavedGif(c)) ? "GIF saved" : "GIF removed")) });
  add(!failed && !isCallEvent(ev), { label: "Forward", icon: "forward", onSelect: () => useUi.setState({ forwarding: album }) });
  add(canMove(room, album), { label: "Move", icon: "move", onSelect: () => openModal(<MoveDialog room={room} events={album} fromThread={ctx.threadId} />) });
  add(!isCallEvent(ev), { label: "Select", icon: "ok", onSelect: () => useUi.setState({ selection: { roomId: room.roomId, ids: new Set(album.map((e) => e.getId()!)) } }) });
  add(true, { label: "Info", icon: "info", separator: true, onSelect: () => openModal(<MessageInfo ev={ev} room={room} />) });
  add(!own, { label: "Report", icon: "flag", danger: true, onSelect: () => promptDialog({
    title: "Report message", label: "What's wrong with it?", confirm: "Report", text: "The report goes to your server's administrators. They may not be able to read encrypted messages.",
    onSubmit: async (reason) => { await client.reportEvent(room.roomId, id, -100, reason); toast("Thanks. The report was sent."); },
  }) });
  add(canDelete, { label: "Delete", icon: "trash", danger: true, onSelect: () => confirmDelete(album) });

  const canReact = state.maySendEvent(EventType.Reaction, me) && !failed;
  const react = (key: string) => {
    closeMenu();
    haptic("light");
    rememberEmoji(key);
    attempt(() => toggleReaction(room, album, key));
  };
  openMenu(held ? shorter(items) : items, at, canReact ? (
    <ReactionBar onPick={react} onMore={() => openMenu([], at, <div className="picker-pop"><EmojiPicker onPick={react} /></div>)} />
  ) : undefined, held);
}

/** On a phone the whole list would cover the chat, so what people rarely need waits behind "More". */
const RARE = new Set(["Move", "Copy link", "Info", "Report", "Add to stickers", "Save GIF"]);
function shorter(items: MenuItem[]): MenuItem[] {
  const rare = items.filter((i) => RARE.has(i.label)).map((i) => ({ ...i, separator: false }));
  const select = items.find((i) => i.label === "Select");
  const main = items.filter((i) => !RARE.has(i.label) && i !== select);
  if (rare.length < 2) return items;
  return [...main, ...(select ? [{ ...select, separator: true }] : []), { label: "More", icon: "more", separator: !select, more: rare, onSelect: () => undefined }];
}

export function confirmDelete(events: MatrixEvent[], done?: () => void): void {
  const n = events.length;
  confirmDialog({
    title: n === 1 ? "Delete message" : `Delete ${n} messages`,
    text: `${n === 1 ? "It" : "They"} will be deleted for everyone in this chat.`,
    confirm: "Delete",
    danger: true,
    onConfirm: async () => {
      await deleteMessages(events);
      done?.();
    },
  });
}

export function showReactors(room: Room, album: MatrixEvent[]): void {
  openModal(
    <Dialog title="Reactions" actions={<Button variant="plain" onClick={closeModal}>Done</Button>}>
      <div className="dialog-list">
        {albumReactions(room, album).flatMap(([key, list]) => list.map((e) => {
          const uid = e.getSender()!;
          return <Row key={key + uid} leading={<Avatar id={uid} name={memberName(room, uid)} mxc={room.getMember(uid)?.getMxcAvatarUrl()} size={36} />} title={memberName(room, uid)} value={<ReactionKey value={key} />} />;
        }))}
      </div>
    </Dialog>,
  );
}

function MessageInfo({ ev, room }: { ev: MatrixEvent; room: Room }) {
  const [source, setSource] = useState(false);
  const order = room.getLiveTimeline().getEvents();
  const from = order.indexOf(ev);
  const readers = new Map<string, number>();
  if (from >= 0) for (const e of order.slice(from)) for (const r of room.getReceiptsForEvent(e)) if (r.userId !== ev.getSender() && r.userId !== room.myUserId) readers.set(r.userId, r.data.ts);
  return (
    <Sheet><SheetPage title="Message info" action={<Button variant="plain" onClick={() => setSource(!source)}>{source ? "Details" : "View source"}</Button>}>
      {source ? <pre className="source">{JSON.stringify(ev.getEffectiveEvent(), null, 2)}</pre> : (
        <div>
          <Section>
            <Row title="From" value={truncate(memberName(room, ev.getSender()), 30)} />
            <Row title="Sent" value={fullTime(ev.getTs())} />
            <Row title="Encryption" value={ev.isEncrypted() ? "End-to-end encrypted" : "Not encrypted"} />
            {ev.replacingEventDate() && <Row title="Edited" value={fullTime(ev.replacingEventDate()!.getTime())} />}
          </Section>
          {readers.size > 0 && (
            <Section title={`Seen by ${readers.size}`}>
              {[...readers].map(([uid, ts]) => <Row key={uid} leading={<Avatar id={uid} name={memberName(room, uid)} mxc={room.getMember(uid)?.getMxcAvatarUrl()} size={36} />} title={memberName(room, uid)} subtitle={fullTime(ts)} />)}
            </Section>
          )}
        </div>
      )}
    </SheetPage></Sheet>
  );
}
