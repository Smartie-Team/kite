import { tr } from "@/i18n";
import { trx } from "@/ui/trx";
import { movedFrom } from "@/matrix/move";
import { threadUnread } from "@/matrix/rooms";
import { isQuiet, threadLevel } from "@/matrix/threadNotify";
import { EventShieldColour, EventShieldReason, type EventEncryptionInfo } from "matrix-js-sdk/lib/crypto-api";
import { EventType, MatrixEventEvent, RelationType, type MatrixEvent, type Room } from "matrix-js-sdk";
import { Component, memo, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { KEYS } from "@/config";
import { useClient } from "@/matrix/client";
import { onDevicesChanged, useCryptoStore } from "@/matrix/crypto";
import { blockedPeople, callSummary, captionOf, isBeaconStart, isCallEvent, isEdited, isPollStart, isRoundVideo, memberName, replyTargetId, sendState, spokenWords, summarize, truncate, watchBlocked, type SendState } from "@/matrix/events";
import { isGallery, piecesOf } from "@/matrix/gallery";
import { sourceOf, thumbOf, useMedia } from "@/matrix/media";
import { toggleReaction } from "@/matrix/messages";
import { useThreadMarks } from "@/matrix/threadMarks";
import { replyCount } from "@/matrix/threads";
import { startCall } from "@/matrix/calls";
import { haptic, isTouch } from "@/platform";
import { getSettings, useSettings } from "@/settings";
import { Icon } from "@/ui/Icon";
import { Avatar, CheckMark, colorIndex, ThreadBadge } from "@/ui/kit";
import { freezeScroll, keepsSideways, sideways, speed, stretch, type Sample } from "@/ui/gestures";
import { animate, carriedVelocity, Spring } from "@/ui/spring";
import { useContextTrigger } from "@/ui/hooks";
import { attempt, toast, useUi } from "@/ui/store";
import { fullTime, plural, timeOf } from "@/ui/time";
import { Album, AudioBody, FileBody, isInlineMedia, jumboCount, LinkPreview, LocationBody, mediaBox, MediaTile, openViewer, PollBody, RoundVideo, StickerBody, TextBody } from "./content";
import { openMessageMenu, showReactors } from "./actions";
import { BeaconBody } from "./beacon";
import { DoneIcon } from "./threadActions";
import type { MessageItem } from "./timelineModel";

/** Handlers shared by every message in a chat. Stable identity, so memoised rows don't re-render. */
export interface MessageContext {
  room: Room;
  me: string;
  isGroup: boolean;
  isSaved: boolean;
  threadId: string | null;
  reply(ev: MatrixEvent, quote?: string): void;
  edit(ev: MatrixEvent): void;
  jump(eventId: string): void;
  retry(ev: MatrixEvent): void;
}

export function reactionsOf(room: Room, eventId: string): [string, MatrixEvent[]][] {
  const sorted = room.relations.getChildEventsForEvent(eventId, RelationType.Annotation, EventType.Reaction)?.getSortedAnnotationsByKey() ?? [];
  return sorted
    .map(([key, set]) => {
      const bySender = new Map<string, MatrixEvent>();
      for (const e of set) if (!e.isRedacted()) bySender.set(e.getSender()!, e);
      return [key, [...bySender.values()]] as [string, MatrixEvent[]];
    })
    .filter(([, list]) => list.length);
}

/** Photos sent together are one message to people, so a reaction to any of them is one to all. */
export function albumReactions(room: Room, album: MatrixEvent[]): [string, MatrixEvent[]][] {
  if (album.length === 1) return reactionsOf(room, album[0]!.getId()!);
  const all = new Map<string, Map<string, MatrixEvent>>();
  for (const ev of album) for (const [key, list] of reactionsOf(room, ev.getId()!)) {
    const bySender = all.get(key) ?? new Map<string, MatrixEvent>();
    all.set(key, bySender);
    for (const e of list) bySender.set(e.getSender()!, e);
  }
  return [...all].map(([key, m]) => [key, [...m.values()]] as [string, MatrixEvent[]]).sort((a, b) => b[1].length - a[1].length);
}

/** Everything that can change how a message looks, as a string for cheap comparison. */
export function messageSignature(item: MessageItem, room: Room, read: boolean): string {
  return item.album
    .map((ev) => {
      const id = ev.getId()!;
      const reactions = reactionsOf(room, id).map(([k, l]) => `${k}${l.map((e) => e.getSender()).join("+")}`).join();
      // Not from the message: the SDK may have two copies of it, and tells nobody when the one on screen gets its thread.
      const thread = room.getThread(id);
      const reply = replyTargetId(ev);
      const target = reply ? room.findEventById(reply) : undefined;
      return [id, ev.getAssociatedStatus(), ev.replacingEventId(), ev.getType(), ev.isDecryptionFailure(), ev.isRedacted(), reactions, thread ? threadUnread(room, id) : 0, thread ? threadLevel(room.client, id) : "", thread ? replyCount(thread) : 0, target?.getId(), target?.isRedacted(), isCallEvent(ev) ? callSummary(ev, room).text : ""].join("~");
    })
    .concat(String(read), String(item.first), String(item.last))
    .join("|");
}

/* ---------- pieces ---------- */

function Checks({ state }: { state: SendState }) {
  if (state === "failed") return <Icon name="alert" size={14} className="failed" />;
  const label = { sending: tr`Sending`, sent: tr`Sent`, read: tr`Read` }[state];
  return <span className={`checks ${state}`} role="img" aria-label={label}><Icon name={state === "sending" ? "clock" : state === "read" ? "checks" : "check"} size={state === "sending" ? 12 : 16} stroke={2.2} /></span>;
}

function Meta({ ev, own, read, saved }: { ev: MatrixEvent; own: boolean; read: boolean; saved: boolean }) {
  return (
    <span className="meta" title={fullTime(ev.getTs())}>
      <Shield ev={ev} />
      {isEdited(ev) && <span>{tr`edited`}</span>}
      <time dateTime={new Date(ev.getTs()).toISOString()}>{timeOf(ev.getTs())}</time>
      {own && <Checks state={sendState(ev, read || saved)} />}
    </span>
  );
}

const SHIELD_TEXT: Partial<Record<EventShieldReason, string>> = {
  [EventShieldReason.SENT_IN_CLEAR]: tr`This message wasn't encrypted`,
  [EventShieldReason.UNSIGNED_DEVICE]: tr`Sent from a device its owner hasn't verified`,
  [EventShieldReason.UNKNOWN_DEVICE]: tr`Sent from a device that has been removed`,
  [EventShieldReason.VERIFICATION_VIOLATION]: tr`The sender's verified identity has changed`,
  [EventShieldReason.MISMATCHED_SENDER_KEY]: tr`Encrypted by an unexpected device`,
  [EventShieldReason.MISMATCHED_SENDER]: tr`The sender doesn't match the encrypting device`,
};
/** Someone who has just signed in vouches for the new device within moments. Until then it's no reason to warn. */
const SETTLING = [EventShieldReason.UNSIGNED_DEVICE, EventShieldReason.UNKNOWN_DEVICE];
const SETTLE_MS = 2 * 60_000;
/** Warns only when something is actually wrong; ordinary unverified senders aren't flagged. */
function Shield({ ev }: { ev: MatrixEvent }) {
  const client = useClient();
  const [info, setInfo] = useState<EventEncryptionInfo | null>(null);
  const encrypted = ev.isEncrypted();
  // The server returns a transaction ID to the device that sent the message. Checking those would flash a false warning
  // in the gap before the server's copy arrives. It says nothing about messages from others: a server can put it on any.
  const sentHere = !!ev.status || (ev.getSender() === client.getUserId() && (!!ev.getTxnId() || !!ev.getUnsigned().transaction_id));
  const edit = ev.replacingEvent();
  useEffect(() => {
    if (!encrypted || sentHere) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopWatching: (() => void) | undefined;
    // The words on the screen are those of the edit, so it counts too.
    const check = () => void Promise.all([ev, edit].filter((e) => e?.isEncrypted()).map((e) => client.getCrypto()?.getEncryptionInfoForEvent(e!)))
      .then((all) => {
        if (!live) return;
        clearTimeout(timer);
        const bad = all.find((i) => i?.shieldColour === EventShieldColour.RED) ?? null;
        const early = bad?.shieldReason != null && SETTLING.includes(bad.shieldReason) ? Math.min(SETTLE_MS, ev.getTs() + SETTLE_MS - Date.now()) : 0;
        if (early > 0) timer = setTimeout(check, early);
        setInfo(early > 0 ? null : bad);
        // The warning goes as soon as the device is verified.
        if (bad) stopWatching ??= onDevicesChanged(client, ev.getSender()!, check);
      }).catch(() => undefined);
    check();
    ev.on(MatrixEventEvent.Decrypted, check);
    return () => {
      live = false;
      clearTimeout(timer);
      stopWatching?.();
      ev.off(MatrixEventEvent.Decrypted, check);
    };
  }, [ev, edit, encrypted, sentHere]);
  if (ev.status) return null;
  const inRoom = client.getRoom(ev.getRoomId())?.hasEncryptionStateEvent();
  if (inRoom && !encrypted && !ev.isState() && !ev.isSending()) return <Warning text={SHIELD_TEXT[EventShieldReason.SENT_IN_CLEAR]!} />;
  if (!info || info.shieldColour !== EventShieldColour.RED || info.shieldReason === null) return null;
  return <Warning text={SHIELD_TEXT[info.shieldReason] ?? tr`Couldn't confirm who sent this`} />;
}
/** A finger can't hover, so a tap says what's wrong. */
const Warning = ({ text }: { text: string }) => <button type="button" className="shield" title={text} aria-label={text} onClick={(e) => (e.stopPropagation(), toast(text))}><Icon name="shield" size={14} /></button>;

export function QuoteBlock({ ev, room, onClick }: { ev: MatrixEvent | undefined; room: Room; onClick?: () => void }) {
  const hidden = useSyncExternalStore(watchBlocked, blockedPeople).has(ev?.getSender() ?? "");
  const first = ev && !hidden ? piecesOf(ev)[0]! : undefined;
  const f = first?.getContent();
  const thumb = f && isInlineMedia(first!) ? (thumbOf(f.info) ?? (f.msgtype === "m.image" ? sourceOf(f) : null)) : null;
  const media = useMedia(thumb, { thumb: thumb?.mxc ? { w: 96, h: 96, crop: true } : undefined, mimetype: "image/jpeg" });
  return (
    <button type="button" className="quote" data-color={ev ? colorIndex(ev.getSender()!) : 0} onClick={(e) => (e.stopPropagation(), onClick?.())}>
      {media.url && <img src={media.url} alt="" />}
      <span>
        <b>{ev && !hidden ? memberName(room, ev.getSender()) : tr`Message`}</b>
        <span>{!ev ? tr`Loading…` : ev.isRedacted() ? tr`Deleted message` : truncate(summarize(ev, room), 120)}</span>
      </span>
    </button>
  );
}

function ReplyQuote({ ev, room, jump }: { ev: MatrixEvent; room: Room; jump: (id: string) => void }) {
  const client = useClient();
  const id = replyTargetId(ev)!;
  const local = room.findEventById(id);
  const [fetched, setFetched] = useState<MatrixEvent | undefined>();
  useEffect(() => {
    if (local) return;
    let live = true;
    void client
      .fetchRoomEvent(room.roomId, id)
      .then(async (raw) => {
        const target = client.getEventMapper({ decrypt: false })(raw);
        await client.decryptEventIfNeeded(target);
        if (live) setFetched(target);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [id, !local]);
  return <QuoteBlock ev={local ?? fetched} room={room} onClick={() => jump(id)} />;
}

function Reactions({ album, room, me, isGroup }: { album: MatrixEvent[]; room: Room; me: string; isGroup: boolean }) {
  const list = albumReactions(room, album);
  if (!list.length) return null;
  const faces = isGroup && list.reduce((n, [, l]) => n + l.length, 0) <= 4;
  return (
    <div className="reactions">
      {list.map(([key, events]) => {
        const mine = events.some((e) => e.getSender() === me);
        const names = events.map((e) => memberName(room, e.getSender())).join(", ");
        return (
          <button key={key} type="button" className="reaction" data-mine={mine || undefined} title={names} aria-pressed={mine} aria-label={`${key}, ${plural(events.length, "reaction")}`}
            onClick={(e) => (e.stopPropagation(), haptic("light"), attempt(() => toggleReaction(room, album, key)))}
            onContextMenu={(e) => (e.preventDefault(), e.stopPropagation(), showReactors(room, album))}>
            <ReactionKey value={key} />
            {faces ? events.map((e) => <Avatar key={e.getSender()} id={e.getSender()!} name={memberName(room, e.getSender())} mxc={room.getMember(e.getSender()!)?.getMxcAvatarUrl()} size={20} />) : <span>{events.length}</span>}
          </button>
        );
      })}
    </div>
  );
}
export function ReactionKey({ value }: { value: string }) {
  const media = useMedia(value.startsWith("mxc://") ? { mxc: value } : null, { thumb: { w: 96, h: 96 } });
  if (value.startsWith("mxc://")) return media.url ? <img src={media.url} alt="" className="custom-emoji" /> : <span>…</span>;
  return <span className="emoji">{truncate(value, 12)}</span>;
}

function Undecryptable({ ev }: { ev: MatrixEvent }) {
  const status = useCryptoStore((s) => s.status);
  const waiting = ev.isBeingDecrypted() || !ev.isDecryptionFailure();
  const text = waiting ? tr`Decrypting…`
    : status === "verify" ? tr`Verify this device to read this message`
    : status === "history" ? tr`Enter your recovery key to read this message`
    : String(ev.decryptionFailureReason ?? "").includes("NOT_JOINED") ? tr`Sent before you joined`
    : tr`Waiting for the key to this message`;
  return <span className="undecryptable"><Icon name="lock" size={16} />{text}</span>;
}

/* ---------- the row ---------- */

/** A message can hold anything, also what no app would send. One that can't be drawn mustn't take the whole app with it. */
class Contained extends Component<{ signature: string; children: ReactNode }, { broken: string | null }> {
  state = { broken: null as string | null };
  static getDerivedStateFromError = () => ({ broken: "" });
  componentDidCatch(e: Error) {
    console.warn("A message couldn't be shown", e);
    this.setState({ broken: this.props.signature });
  }
  render() {
    const { broken } = this.state;
    if (broken === null || (broken && broken !== this.props.signature)) return this.props.children;
    return <div className="bubble"><span className="muted">{tr`This message can't be shown`}</span></div>;
  }
}

interface RowProps {
  item: MessageItem;
  ctx: MessageContext;
  signature: string;
  read: boolean;
  selected: boolean | null;
}
export const MessageRow = memo(function MessageRow({ item, ctx, signature, read, selected }: RowProps) {
  const { ev, album } = item;
  const { room, me } = ctx;
  const own = ev.getSender() === me;
  const id = ev.getId()!;
  const menu = useContextTrigger((at, el) => openMessageMenu(album.length > 1 ? album.at(-1)! : ev, ctx, at, album, el));
  const swipe = useSwipeToReply(() => ctx.reply(ev), own ? 60 : 45);
  const lastTap = useRef(0);
  /** Two quick taps leave the quick reaction, or take it back. */
  const tap = (e: React.MouseEvent) => {
    if ((e.target as Element).closest("a, button, input, video, [role=slider], .map")) return;
    const now = Date.now();
    const second = now - lastTap.current < 300;
    lastTap.current = second ? 0 : now;
    if (!second || ev.isSending()) return;
    haptic("medium");
    attempt(() => toggleReaction(room, album, getSettings().quickReaction));
  };
  const toggleSelected = () =>
    useUi.setState((s) => {
      if (!s.selection) return s;
      const ids = new Set(s.selection.ids);
      for (const e of album) if (!ids.delete(e.getId()!)) ids.add(e.getId()!);
      return { selection: ids.size ? { ...s.selection, ids } : null };
    });
  return (
    <div className={`message ${own ? "own" : "other"}`} data-id={id} data-ids={album.length > 1 ? album.map((e) => e.getId()).join(" ") : undefined} data-read-id={album.at(-1)!.getId()} data-first={item.first || undefined} data-last={item.last || undefined} data-selecting={selected !== null || undefined} data-selected={selected || undefined}
      onClickCapture={selected !== null ? (e) => (e.preventDefault(), e.stopPropagation(), toggleSelected()) : undefined}
      onClick={isTouch && selected === null ? tap : undefined}
      onDoubleClick={() => !isTouch && selected === null && ctx.reply(ev)}
      {...swipe.handlers} {...(isTouch ? {} : menu)}>
      {selected !== null && <CheckMark checked={selected} />}
      <span className="swipe-hint" aria-hidden><svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="16.5" pathLength={100} strokeDasharray={100} strokeDashoffset={100} /></svg><Icon name="reply" size={18} /></span>
      <div className="bubble-wrap" ref={swipe.ref} {...(isTouch ? menu : {})}>
        <Contained signature={signature}><Bubble item={item} ctx={ctx} read={read} own={own} /></Contained>
      </div>
      {!own && !isTouch && selected === null && <QuickReact onPick={(key) => attempt(() => toggleReaction(room, album, key))} />}
    </div>
  );
}, (a, b) => a.signature === b.signature && a.selected === b.selected && a.ctx === b.ctx && a.item.key === b.item.key);

/** By itself, because the message isn't drawn again when the setting changes. */
function QuickReact({ onPick }: { onPick: (key: string) => void }) {
  const key = useSettings((s) => s.quickReaction);
  return <button type="button" className="hover-react" aria-label={tr`React ${key}`} onClick={() => onPick(key)}><span className="emoji">{key}</span></button>;
}

function Bubble({ item, ctx, read, own }: { item: MessageItem; ctx: MessageContext; read: boolean; own: boolean }) {
  const { ev, album } = item;
  const { room, me } = ctx;
  const c = ev.getContent();
  const type = ev.getType();
  const state = own ? sendState(ev, read) : null;
  const name = memberName(room, ev.getSender());
  const showName = !own && ctx.isGroup && item.first;
  const from = c[KEYS.forwarded] as { user_id?: unknown; name?: unknown } | undefined;
  const word = (v: unknown) => (typeof v === "string" ? v : undefined);
  const forwarded = from && { user_id: word(from.user_id), name: word(from.name) };
  const reply = replyTargetId(ev);
  // In an album each photo can have a thread of its own. Most apps start it from the one with the caption.
  const threads = ctx.threadId ? [] : album.flatMap((e) => { const thread = room.getThread(e.getId()!); const count = thread ? replyCount(thread) : 0; return count ? [{ e, count }] : []; });
  const meta = <Meta ev={album.at(-1)!} own={own} read={read} saved={ctx.isSaved} />;
  const failedBar = state === "failed" && <button type="button" className="retry" onClick={(e) => (e.stopPropagation(), ctx.retry(ev))}><Icon name="refresh" size={14} />{tr`Not sent. Tap to retry`}</button>;

  // Emoji-only messages, stickers and video notes float without a bubble.
  const jumbo = jumboCount(ev);
  const round = type === EventType.RoomMessage && isRoundVideo(c);
  if ((jumbo > 0 || type === EventType.Sticker || round) && !ev.isDecryptionFailure()) {
    return (
      <div className="bare">
        {showName && <span className="sender" data-color={colorIndex(ev.getSender()!)}>{name}</span>}
        {reply && <div className="bare-quote"><ReplyQuote ev={ev} room={room} jump={ctx.jump} /></div>}
        {round ? <RoundVideo ev={ev} /> : type === EventType.Sticker ? <StickerBody ev={ev} /> : <div className={`jumbo n${Math.min(jumbo, 4)}`}>{String(c.body)}</div>}
        <span className="bare-meta">{meta}</span>
        <Reactions album={album} room={room} me={me} isGroup={ctx.isGroup} />
        {failedBar}
      </div>
    );
  }

  // Photos come one by one or several in one message.
  const pieces = album.flatMap(piecesOf);
  const tiles = pieces.filter(isInlineMedia);
  const inlineMedia = tiles.length > 0;
  const gallery = isGallery(c);
  const caption = captionOf(album.at(-1)!.getContent());
  const location = c.msgtype === "m.location";
  const mediaOnly = (inlineMedia && !caption && pieces.length === tiles.length) || location;
  let body;
  let text = false;
  if (ev.isDecryptionFailure() || type === EventType.RoomMessageEncrypted) body = <Undecryptable ev={ev} />;
  else if (isCallEvent(ev)) body = <CallBody ev={ev} room={room} />;
  else if (isPollStart(ev)) body = <PollBody ev={ev} room={room} />;
  else if (isBeaconStart(ev)) body = <BeaconBody ev={ev} room={room} />;
  else if (inlineMedia || (gallery && pieces[0] !== ev)) {
    body = (
      <>
        {tiles.length > 1 ? <Album events={tiles} onOpen={(e) => openViewer(room, e, ctx.threadId)} /> : tiles.map((e) => <MediaTile key={e.getId()} ev={e} onOpen={() => openViewer(room, e, ctx.threadId)} />)}
        {gallery && pieces.length > tiles.length && <div className="gallery-files">{pieces.filter((e) => !tiles.includes(e)).map((e) => e.getContent().msgtype === "m.audio" ? <AudioBody key={e.getId()} ev={e} /> : <FileBody key={e.getId()} ev={e} />)}</div>}
        {caption && <div className="caption"><CaptionText ev={album.at(-1)!} /></div>}
      </>
    );
  } else if (c.msgtype === "m.audio") body = <><AudioBody ev={ev} />{caption && !spokenWords(c) && <CaptionText ev={ev} />}</>;
  else if (c.msgtype === "m.file") body = <><FileBody ev={ev} />{caption && <CaptionText ev={ev} />}</>;
  else if (location) body = <LocationBody ev={ev} />;
  else {
    text = true;
    body = <TextBody ev={ev} room={room} />;
  }
  const metaWidth = 14 + timeOf(ev.getTs()).length * 6.4 + (isEdited(ev) ? 38 : 0) + (own ? 20 : 0);
  const style: Record<string, string | number> = {
    "--meta-w": `${metaWidth}px`,
    ...(tiles.length === 1 ? { width: mediaBox(tiles[0]!.getContent().info).width, "--media-h": `${mediaBox(tiles[0]!.getContent().info).height}px` } : inlineMedia ? { width: 420 } : {}),
  };
  const moved = movedFrom(c);
  const header = showName || forwarded || moved || reply;
  return (
    <div className="bubble" data-media={inlineMedia || location || undefined} data-media-only={(mediaOnly && !header) || undefined} data-tail={item.last || undefined} style={style}>
      {showName && <button type="button" className="sender" data-color={colorIndex(ev.getSender()!)} onClick={() => useUi.getState().pushInfo({ type: "user", userId: ev.getSender()!, roomId: room.roomId })}>{name}{roleBadge(room, ev.getSender()!)}</button>}
      {forwarded && (
        <button type="button" className="forwarded" onClick={() => forwarded.user_id && useUi.getState().pushInfo({ type: "user", userId: forwarded.user_id })}>
          {trx`Forwarded from ${<b>{forwarded.name ?? forwarded.user_id ?? tr`someone`}</b>}`}
        </button>
      )}
      {moved && (
        <button type="button" className="forwarded" onClick={() => useUi.getState().pushInfo({ type: "user", userId: moved.user_id, roomId: room.roomId })}>
          {trx`Moved, written by ${<b>{moved.user_id === me ? tr`you` : moved.name}</b>} ${fullTime(moved.ts)}`}
        </button>
      )}
      {reply && <ReplyQuote ev={ev} room={room} jump={ctx.jump} />}
      {body}
      {text && <LinkPreview ev={ev} room={room} />}
      <Reactions album={album} room={room} me={me} isGroup={ctx.isGroup} />
      {meta}
      {failedBar}
      {threads.map(({ e, count }) => <ThreadBar key={e.getId()} ev={e} room={room} count={count} fresh={threadUnread(room, e.getId()!)} />)}
    </div>
  );
}

function CaptionText({ ev }: { ev: MatrixEvent }) {
  const room = useClient().getRoom(ev.getRoomId())!;
  return <TextBody ev={ev} room={room} />;
}
function roleBadge(room: Room, userId: string) {
  const pl = room.getMember(userId)?.powerLevel ?? 0;
  return pl >= 100 ? <small>{tr`owner`}</small> : pl >= 50 ? <small>{tr`admin`}</small> : null;
}

function CallBody({ ev, room }: { ev: MatrixEvent; room: Room }) {
  const s = callSummary(ev, room);
  return (
    <button type="button" className="call-body" onClick={(e) => (e.stopPropagation(), attempt(() => startCall(room.roomId, s.video)))}>
      <span><b>{s.text}</b><small data-missed={s.missed || undefined}><Icon name={s.outgoing ? "forward" : "reply"} size={13} />{timeOf(ev.getTs())}</small></span>
      <Icon name={s.video ? "video" : "phone"} size={24} />
    </button>
  );
}

/* ---------- swipe to reply ---------- */

/** Swipe a message left with a finger, or with two fingers on a trackpad. `far` is how far counts as a reply. */
function useSwipeToReply(onReply: () => void, far: number) {
  const ref = useRef<HTMLDivElement>(null);
  const wheel = useRef({ x: 0, y: 0, most: 0, over: false, timer: 0 });
  const s = useRef<{ x: number; y: number; dx: number; felt: boolean; on: boolean; samples: Sample[]; thaw?: () => void } | null>(null);
  const spring = useRef<{ x: Spring; stop?: () => void }>({ x: new Spring(0, 0.4, 0.78) });
  useEffect(() => () => spring.current.stop?.(), []);
  const move = (next: number) => {
    const el = ref.current;
    if (!el) return;
    const { x } = spring.current;
    x.value = x.target = next;
    el.style.transform = next ? `translate3d(${next}px, 0, 0)` : "";
    const hint = el.previousElementSibling as HTMLElement;
    const p = Math.min(1, Math.max(0, -next / far));
    hint.style.opacity = String(Math.min(1, p * 1.2));
    hint.style.transform = `scale(${0.65 + 0.35 * Math.min(1, p * 1.2)})`;
    hint.querySelector("circle")!.style.strokeDashoffset = String(100 * (1 - p));
  };
  /** Lets go: the message springs back with the speed the finger had, in pixels per second. */
  const settle = (velocity = 0, response = 0.4, damping = 0.78) => {
    s.current = null;
    const it = spring.current;
    it.stop?.();
    const from = it.x.value;
    if (!from) return;
    if (document.documentElement.hasAttribute("data-reduce-motion")) return move(0);
    const x = new Spring(from, response, damping, 0);
    x.velocity = carriedVelocity(velocity, from, 0);
    it.stop = animate((dt) => {
      x.advance(dt);
      const done = Math.abs(x.value) < 0.2 && Math.abs(x.velocity) < 5;
      move(done ? 0 : x.value);
      return !done;
    });
  };
  if (!isTouch) {
    const onWheel = (e: React.WheelEvent) => {
      const w = wheel.current;
      if (e.ctrlKey || e.shiftKey || (e.target as Element).closest("pre, table") || (!w.timer && Math.abs(e.deltaX) < 2)) return;
      clearTimeout(w.timer);
      const letGo = () => {
        w.over = true;
        settle(0, 0.22, 1);
      };
      w.timer = window.setTimeout(() => {
        if (!w.over) letGo();
        wheel.current = { x: 0, y: 0, most: 0, over: false, timer: 0 };
      }, 90);
      if (w.over) return;
      w.x += e.deltaX;
      w.y += Math.abs(e.deltaY);
      w.most = Math.max(w.most, Math.abs(e.deltaX));
      const aside = w.x > w.y * 1.4;
      if (aside && w.x > 8) move(-Math.min(w.x, far));
      // A trackpad never says when the fingers lift, and goes on for up to a second by itself, slower and slower. Waiting
      // for the end of that kept the message aside. So it goes back once it was far enough, or once it only rolls out.
      if (aside && w.x >= far) {
        letGo();
        onReply();
      } else if (w.most > 8 && Math.abs(e.deltaX) < w.most * 0.2) letGo();
    };
    return { ref, handlers: { onWheel } };
  }
  return {
    ref,
    handlers: {
      onTouchStart: (e: React.TouchEvent) => {
        const t = e.touches[0]!;
        if (t.clientX > 28 && !keepsSideways(e.target as Element, e.currentTarget, "left")) s.current = { x: t.clientX, y: t.clientY, dx: 0, felt: false, on: false, samples: [] };
      },
      onTouchMove: (e: React.TouchEvent) => {
        if (useUi.getState().menu) return; // That finger is choosing from the menu.
        const st = s.current;
        const el = ref.current;
        if (!st || !el) return;
        const t = e.touches[0]!;
        const dx = t.clientX - st.x;
        const dy = t.clientY - st.y;
        st.samples.push({ x: t.clientX, t: e.timeStamp });
        if (!st.on) {
          const intent = sideways(dx, dy);
          if (intent === null) return;
          if (!intent || dx > 0) return void (s.current = null);
          st.on = true;
          st.thaw = freezeScroll(e.target as Element);
          spring.current.stop?.();
        }
        st.dx = Math.min(0, dx);
        if (!st.felt && -st.dx >= far) {
          st.felt = true;
          haptic("heavy");
        }
        move(-stretch(-st.dx, far));
      },
      onTouchEnd: (e: React.TouchEvent) => {
        const st = s.current;
        if (!st?.on) return void (s.current = null);
        st.thaw?.();
        if (-st.dx >= far) onReply();
        settle(speed(st.samples, e.timeStamp) * 1000);
      },
      onTouchCancel: () => (s.current?.thaw?.(), settle()),
    },
  };
}

/** Leads into the thread under a message. By itself, so only messages with a thread follow what changes in the chat. */
function ThreadBar({ ev, room, count, fresh }: { ev: MatrixEvent; room: Room; count: number; fresh: number }) {
  const { name, done } = useThreadMarks(room, ev);
  return (
    <button type="button" className="comments" onClick={(e) => (e.stopPropagation(), useUi.getState().pushInfo({ type: "thread", roomId: room.roomId, threadId: ev.getId()! }))}>
      {done ? <DoneIcon size={18} /> : <Icon name="chat" size={18} />}
      {name && <span className="thread-name" dir="auto">{name}</span>}
      <span className="thread-count">{plural(count, "reply", "replies")}</span>
      {fresh > 0 && <ThreadBadge count={fresh} muted={isQuiet(threadLevel(room.client, ev.getId()!))} label={plural(fresh, "new reply", "new replies")} />}
      <Icon name="right" size={16} />
    </button>
  );
}
