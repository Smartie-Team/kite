import { plural, tr } from "@/i18n";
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
import { remindItems } from "./remind";
import { albumReactions, ReactionKey, type MessageContext } from "./Message";

function ReactionBar({ onPick, onMore }: { onPick: (key: string) => void; onMore: () => void }) {
  const recent = useSettings((s) => s.recentEmoji);
  const first = useSettings((s) => s.quickReaction);
  const quick = [...new Set([first, ...recent, "👍", "❤️", "😂", "🔥", "🎉", "😢"])].slice(0, 7);
  return (
    <div className="reaction-bar" role="group" aria-label={tr`React`}>
      {quick.map((e, i) => <button key={e} type="button" className="emoji" style={{ animationDelay: `${i * 18}ms` }} aria-label={tr`React ${e}`} onClick={() => onPick(e)}>{e}</button>)}
      <button type="button" className="more" aria-label={tr`More reactions`} onClick={onMore}><Icon name="down" size={20} /></button>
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
      { label: tr`Try again`, icon: "refresh", onSelect: () => ctx.retry(ev) },
      { label: tr`Delete`, icon: "trash", danger: true, onSelect: () => attempt(() => deleteMessages([ev])) },
    ], at, undefined, held);
  }
  if (ev.isSending()) {
    const text = plainBody(c);
    return text ? openMenu([{ label: tr`Copy text`, icon: "copy", onSelect: () => attempt(() => copyText(text), tr`Copied`) }], at, undefined, held) : undefined;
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

  add(canSend && !failed, { label: tr`Reply`, icon: "reply", onSelect: () => ctx.reply(ev) });
  add(canSend && isText && !failed && quote, { label: tr`Quote`, icon: "quote", onSelect: () => ctx.reply(ev, quote) });
  add(!ctx.threadId && canSend && !failed && !isCallEvent(ev), { label: threaded.getThread() ? tr`View thread` : tr`Reply in thread`, icon: "chat", onSelect: () => useUi.getState().pushInfo({ type: "thread", roomId: room.roomId, threadId: threaded.threadRootId ?? threaded.getId()! }) });
  add(own && canSend && isText && !failed && c.msgtype !== "m.location" && !("org.matrix.msc3245.voice" in c), { label: tr`Edit`, icon: "edit", onSelect: () => ctx.edit(ev) });
  add(!isCallEvent(ev) && !failed, { label: tr`Remind me`, icon: "clock", more: remindItems(room, ev), onSelect: () => undefined });
  add(canPin && !failed, { label: pinned ? tr`Unpin` : tr`Pin`, icon: pinned ? "unpin" : "pin", onSelect: () => attempt(() => setPinnedMessage(room, id, !pinned)) });
  add(isText && !failed && (selected || plainBody(c)), { label: selected ? tr`Copy selected text` : tr`Copy text`, icon: "copy", onSelect: () => attempt(() => copyText(selected || plainBody(c)), tr`Copied`) });
  add(media && c.msgtype === "m.image" && album.length === 1, { label: tr`Copy picture`, icon: "copy", onSelect: () => attempt(() => copyImage(downloadBlob(sourceOf(c)!, { mimetype: c.info?.mimetype })), tr`Picture copied`) });
  add(!failed, { label: tr`Copy link`, icon: "link", onSelect: () => attempt(() => copyText(chatLink(room, id)), tr`Link copied`) });
  add(media, { label: files.length > 1 ? tr`Save all` : tr`Save`, icon: "download", onSelect: () => attempt(async () => {
    for (const e of files) {
      const ec = e.getContent();
      await saveFile(await downloadBlob(sourceOf(ec)!, { mimetype: ec.info?.mimetype }), fileNameOf(ec));
    }
  }) });
  add(ev.getType() === EventType.Sticker || (inlineMedia(ev) && c.msgtype === "m.image" && c.url), { label: tr`Add to stickers`, icon: "sticker", onSelect: () => attempt(() => addToPersonalPack({ mxc: String(c.url), body: String(c.body ?? "sticker"), info: c.info }), tr`Added to your stickers`) });
  add(c.info?.mimetype === "image/gif", { label: tr`Save GIF`, icon: "star", onSelect: () => attempt(async () => toast((await toggleSavedGif(c)) ? tr`GIF saved` : tr`GIF removed`)) });
  add(!failed && !isCallEvent(ev), { label: tr`Forward`, icon: "forward", onSelect: () => useUi.setState({ forwarding: album }) });
  add(canMove(room, album), { label: tr`Move`, icon: "move", onSelect: () => openModal(<MoveDialog room={room} events={album} fromThread={ctx.threadId} />) });
  add(!isCallEvent(ev), { label: tr`Select`, icon: "ok", onSelect: () => useUi.setState({ selection: { roomId: room.roomId, ids: new Set(album.map((e) => e.getId()!)) } }) });
  add(true, { label: tr`Info`, icon: "info", separator: true, onSelect: () => openModal(<MessageInfo ev={ev} room={room} />) });
  add(!own, { label: tr`Report`, icon: "flag", danger: true, onSelect: () => promptDialog({
    title: tr`Report message`, label: tr`What's wrong with it?`, confirm: tr`Report`, text: tr`The report goes to your server's administrators. They may not be able to read encrypted messages.`,
    onSubmit: async (reason) => { await client.reportEvent(room.roomId, id, -100, reason); toast(tr`Thanks. The report was sent.`); },
  }) });
  add(canDelete, { label: tr`Delete`, icon: "trash", danger: true, onSelect: () => confirmDelete(album) });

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
const RARE = new Set([tr`Remind me`, tr`Move`, tr`Copy link`, tr`Info`, tr`Report`, tr`Add to stickers`, tr`Save GIF`]);
function shorter(items: MenuItem[]): MenuItem[] {
  const rare = items.filter((i) => RARE.has(i.label)).map((i) => ({ ...i, separator: false }));
  const select = items.find((i) => i.label === tr`Select`);
  const main = items.filter((i) => !RARE.has(i.label) && i !== select);
  if (rare.length < 2) return items;
  return [...main, ...(select ? [{ ...select, separator: true }] : []), { label: tr`More`, icon: "more", separator: !select, more: rare, onSelect: () => undefined }];
}

export function confirmDelete(events: MatrixEvent[], done?: () => void): void {
  const n = events.length;
  confirmDialog({
    title: n === 1 ? tr`Delete message` : tr`Delete ${plural(n, "message")}`,
    text: n === 1 ? tr`It will be deleted for everyone in this chat.` : tr`They will be deleted for everyone in this chat.`,
    confirm: tr`Delete`,
    danger: true,
    onConfirm: async () => {
      await deleteMessages(events);
      done?.();
    },
  });
}

export function showReactors(room: Room, album: MatrixEvent[]): void {
  openModal(
    <Dialog title={tr`Reactions`} actions={<Button variant="plain" onClick={closeModal}>{tr`Done`}</Button>}>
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
    <Sheet><SheetPage title={tr`Message info`} action={<Button variant="plain" onClick={() => setSource(!source)}>{source ? tr`Details` : tr`View source`}</Button>}>
      {source ? <pre className="source">{JSON.stringify(ev.getEffectiveEvent(), null, 2)}</pre> : (
        <div>
          <Section>
            <Row title={tr`From`} value={truncate(memberName(room, ev.getSender()), 30)} />
            <Row title={tr`Sent`} value={fullTime(ev.getTs())} />
            <Row title={tr`Encryption`} value={ev.isEncrypted() ? tr`End-to-end encrypted` : tr`Not encrypted`} />
            {ev.replacingEventDate() && <Row title={tr`Edited`} value={fullTime(ev.replacingEventDate()!.getTime())} />}
          </Section>
          {readers.size > 0 && (
            <Section title={tr`Seen by ${readers.size}`}>
              {[...readers].map(([uid, ts]) => <Row key={uid} leading={<Avatar id={uid} name={memberName(room, uid)} mxc={room.getMember(uid)?.getMxcAvatarUrl()} size={36} />} title={memberName(room, uid)} subtitle={fullTime(ts)} />)}
            </Section>
          )}
        </div>
      )}
    </SheetPage></Sheet>
  );
}
