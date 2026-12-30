/** Pure helpers for reading Matrix events: what is shown, how it is summarised, who did what. */
import { tr, translate } from "@/i18n";
import { wordsToText, type Word } from "@/speech/protocol";
import { EventStatus, EventType, M_BEACON_INFO, M_POLL_START, MatrixEvent, MsgType, THREAD_RELATION_TYPE, type MatrixClient, type Room } from "matrix-js-sdk";
import { KEYS } from "@/config";
import type { People } from "./format";
import { galleryName, isGallery } from "./gallery";
import { parseMatrixLink } from "./links";
import { markType } from "./threadRules";

export const GROUP_CALL_NOTIFY = EventType.RTCNotification;
const POLL_TYPES = new Set<string>([M_POLL_START.name, M_POLL_START.altName]);
const BEACON_INFO_TYPES = new Set<string>([M_BEACON_INFO.name, M_BEACON_INFO.altName]);

export const isPollStart = (ev: MatrixEvent) => POLL_TYPES.has(ev.getType());
export const isBeaconStart = (ev: MatrixEvent) => BEACON_INFO_TYPES.has(ev.getType()) && ev.getContent().live !== false;

/**
 * Whether this shows that someone has read what came before it. Writing or joining does. An edit of something old, a reaction,
 * a deletion or a new name don't: people do that on another device without having looked at what's new.
 *
 * Nothing is left of a deleted message, so an answer in a thread looks like one in the chat. It counts only if it was here
 * before and was in the chat.
 */
export function showsReading(ev: MatrixEvent): boolean {
  return ev.isRedacted() ? wroteInChat.has(ev) : saysRead(ev);
}
const wroteInChat = new WeakSet<MatrixEvent>();
const { makeRedacted } = MatrixEvent.prototype;
MatrixEvent.prototype.makeRedacted = function (this: MatrixEvent, ...args: Parameters<typeof makeRedacted>) {
  if (!this.isRedacted() && !this.isRelation(THREAD_RELATION_TYPE.name) && saysRead(this)) wroteInChat.add(this);
  makeRedacted.apply(this, args);
};
function saysRead(ev: MatrixEvent): boolean {
  const type = ev.getType();
  if (type === EventType.RoomMember) return ev.getContent().membership === "join" && ev.getPrevContent().membership !== "join";
  return !ev.isState() && type !== EventType.Reaction && !ev.isRedaction() && !ev.isRelation("m.replace") && !ev.isRelation("m.annotation");
}
export const hasReadBy = (ev: MatrixEvent, me: string) => ev.getSender() === me && showsReading(ev);

/**
 * The server leaves out what blocked people write from then on. What was here before stays with the SDK, so everything that
 * shows or counts messages asks here.
 */
let blocked: ReadonlySet<string> = new Set();
const watching = new Set<() => void>();
export function setBlocked(ids: string[]): void {
  blocked = new Set(ids);
  watching.forEach((l) => l());
}
export const blockedPeople = () => blocked;
export const watchBlocked = (l: () => void) => (watching.add(l), () => void watching.delete(l));
export const isBlocked = (ev: MatrixEvent) => blocked.has(ev.getSender() ?? "");

/** Things that get a bubble: messages, stickers, polls, undecryptable events. */
export function isMessageLike(ev: MatrixEvent): boolean {
  if (ev.isRelation("m.replace") || markType(ev) || isBlocked(ev)) return false;
  const type = ev.getType();
  if (type === EventType.RoomMessage) {
    // Verification requests are handled by the verification dialog.
    return ev.getContent().msgtype !== "m.key.verification.request";
  }
  return type === EventType.Sticker || type === EventType.RoomMessageEncrypted || isPollStart(ev) || isBeaconStart(ev);
}
/** Whether it's for this person, by their rules for notifications. */
export const isMentionOf = (client: MatrixClient, ev: MatrixEvent): boolean =>
  ev.getSender() !== client.getUserId() && !ev.isRedacted() && !ev.isBeingDecrypted() && isMessageLike(ev) && !!client.getPushActionsForEvent(ev)?.tweaks?.highlight;

/** A LiveKit call that rings, as in direct chats. In groups people are only told about the call. */
export const isRing = (ev: MatrixEvent) => ev.getType() === GROUP_CALL_NOTIFY && ev.getContent().notification_type === "ring";
export const isVideoRing = (ev: MatrixEvent) => /video/.test(String(ev.getContent()["m.call.intent"] ?? ""));
export const isCallEvent = (ev: MatrixEvent) => !isBlocked(ev) && (ev.getType() === EventType.CallInvite || isRing(ev));

/** Everything that occupies a row in the timeline. */
export function isVisible(ev: MatrixEvent, room: Room): boolean {
  if (ev.isRedacted()) return false; // Telegram removes deleted messages without a trace.
  if (isMessageLike(ev) || isCallEvent(ev)) return true;
  return serviceText(ev, room) !== null;
}

/** Names the server was asked for, see `askName`. */
export const askedNames = new WeakMap<Room, Map<string, string>>();
export function memberName(room: Room, userId: string | undefined | null): string {
  if (!userId) return tr`Someone`;
  return room.getMember(userId)?.rawDisplayName || askedNames.get(room)?.get(userId) || userId.slice(1).split(":")[0] || userId;
}

/** For drawing mentions: who the message is for, and what people here are called. */
export function peopleIn(room: Room, content: Record<string, any>): People {
  const m = content["m.mentions"] as { user_ids?: unknown; room?: unknown } | undefined;
  const ids = Array.isArray(m?.user_ids) ? m.user_ids.filter((id): id is string => typeof id === "string").slice(0, 50) : [];
  return { nameOf: (id) => memberName(room, id), mentioned: ids, everyone: m?.room === true };
}

export function fileNameOf(content: Record<string, any>): string {
  return [content.filename, content.body].find((v) => typeof v === "string") ?? tr`File`;
}
/** Media captions share `body` with the file name; only a distinct `filename` makes it a caption. */
export function captionOf(content: Record<string, any>): string | undefined {
  if (isGallery(content)) return typeof content.body === "string" && content.body.trim() ? content.body : undefined;
  return content.filename && typeof content.body === "string" && content.body && content.filename !== content.body ? content.body : undefined;
}

export const isVoice = (content: Record<string, unknown>) => "org.matrix.msc3245.voice" in content || "m.voice" in content;
/**
 * The words sent along with a voice message, with the times they were said. They only count if they add up to the
 * message's text, so what people read is always the text itself, also after an edit.
 */
export function spokenWords(content: Record<string, any>): Word[] | null {
  const raw = content[KEYS.transcript]?.words_ms as unknown;
  const text = captionOf(content);
  if (!text || !isVoice(content) || !Array.isArray(raw) || raw.length > 5000) return null;
  const words: Word[] = [];
  for (const w of raw as unknown[]) {
    if (!Array.isArray(w) || typeof w[0] !== "string" || typeof w[1] !== "number" || typeof w[2] !== "number") return null;
    words.push({ text: w[0], start: w[1] / 1000, end: w[2] / 1000, ...(w[3] ? { join: true } : {}) });
  }
  return wordsToText(words) === text ? words : null;
}
export const isRoundVideo = (content: Record<string, unknown>) => content[KEYS.roundVideo] === true;

const USER_ID = /(?<![\w/])@[\w.=/+-]+:[a-z\d][a-z\d.-]*[a-z\d](?::\d+)?/gi;
/** People by the names others know them by. Some apps write out the whole address. */
const withNames = (text: string, room: Room) => text.replace(USER_ID, (id) => `@${memberName(room, id)}`);
/** One-line summary for the chat list, replies, pins and notifications. */
export function summarize(ev: MatrixEvent, room: Room): string {
  // Quotes, pinned messages and names of threads can still lead there.
  if (isBlocked(ev)) return tr`From someone you blocked`;
  if (ev.isRedacted()) return tr`Deleted message`;
  if (ev.isDecryptionFailure()) return tr`Encrypted message`;
  if (ev.getType() === EventType.RoomMessageEncrypted) return tr`Encrypted message`;
  if (isPollStart(ev)) return `📊 ${pollQuestion(ev)}`;
  if (isBeaconStart(ev)) return tr`📍 Live location`;
  if (isCallEvent(ev)) return callSummary(ev, room).text;
  const c = ev.getContent();
  if (ev.getType() === EventType.Sticker) return tr`${c.body || ""} Sticker`.trim();
  if (ev.getType() === EventType.RoomMessage) {
    // A caption can have mentions and bold words like any text.
    const caption = captionOf(c) && withNames(plainBody(c), room);
    if (isGallery(c)) return caption ? `🖼 ${caption}` : galleryName(c);
    switch (c.msgtype) {
      case MsgType.Image:
        return caption ? `🖼 ${caption}` : (c.info as { mimetype?: string })?.mimetype === "image/gif" ? tr`GIF` : tr`🖼 Photo`;
      case MsgType.Video:
        return isRoundVideo(c) ? tr`🎥 Video message` : caption ? `📹 ${caption}` : tr`📹 Video`;
      case MsgType.Audio:
        return isVoice(c) ? `🎤 ${caption ?? tr`Voice message`}` : `🎵 ${fileNameOf(c)}`;
      case MsgType.File:
        return `📎 ${caption ?? fileNameOf(c)}`;
      case MsgType.Location:
        return tr`📍 Location`;
      case MsgType.Emote:
        return `${memberName(room, ev.getSender())} ${withNames(plainBody(c), room)}`;
      default:
        return withNames(plainBody(c), room);
    }
  }
  return serviceText(ev, room) ?? tr`Message`;
}

const textCache = new WeakMap<object, string>();
/** The words of a message as the reader sees them: no markdown or tags, and spoilers stay covered. */
export function plainBody(content: Record<string, any>): string {
  if (content.format !== "org.matrix.custom.html" || typeof content.formatted_body !== "string") return rawBody(content);
  let text = textCache.get(content);
  if (text === undefined) textCache.set(content, (text = htmlToText(content.formatted_body)));
  return text;
}
/** The body as sent, which keeps link targets that formatted text hides behind a label. */
export function rawBody(content: Record<string, any>): string {
  const body = typeof content.body === "string" ? content.body : "";
  return stripReplyFallback(body).replace(/\|\|(.+?)\|\|/gs, (_m, inner: string) => cover(inner));
}
const cover = (s: string) => "▒".repeat(Math.min(s.length, 20));
function htmlToText(html: string): string {
  // Template contents are inert: nothing loads or runs.
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  const walk = (n: Node): string => {
    if (n.nodeType === Node.TEXT_NODE) return n.textContent ?? "";
    if (!(n instanceof Element)) return [...n.childNodes].map(walk).join("");
    const tag = n.tagName;
    if (tag === "MX-REPLY" || tag === "SCRIPT" || tag === "STYLE") return "";
    if (tag === "BR") return "\n";
    if (tag === "IMG") return n.getAttribute("alt") ?? "";
    const inner = [...n.childNodes].map(walk).join("");
    // Apps write a mention with or without the sign. People see it with, like in the message itself.
    if (tag === "A" && !inner.startsWith("@") && parseMatrixLink(n.getAttribute("href") ?? "")?.type === "user") return `@${inner}`;
    if (n.hasAttribute("data-mx-spoiler")) return cover(inner);
    if (tag === "LI") return `• ${inner.trim()}\n`;
    return /^(P|DIV|UL|OL|PRE|BLOCKQUOTE|H[1-6]|TR)$/.test(tag) ? `${inner.trim()}\n` : inner;
  };
  return walk(tpl.content).replace(/\n{3,}/g, "\n\n").trim();
}

/** Older clients prefix replies with a quoted copy of the original. */
export function stripReplyFallback(body: string): string {
  if (!body.startsWith("> <") && !body.startsWith("> * <")) return body;
  const lines = body.split("\n");
  let i = 0;
  while (lines[i]?.startsWith("> ")) i++;
  if (lines[i] === "") i++;
  return lines.slice(i).join("\n");
}

export function pollQuestion(ev: MatrixEvent): string {
  const c = ev.getContent();
  const start = (c[M_POLL_START.name] ?? c[M_POLL_START.altName]) as { question?: Record<string, unknown> } | undefined;
  const q = start?.question ?? {};
  return String(q["m.text"] ?? q["org.matrix.msc1767.text"] ?? q.body ?? tr`Poll`);
}

export interface CallSummary {
  text: string;
  video: boolean;
  missed: boolean;
  outgoing: boolean;
}
const isCallMembership = (ev: MatrixEvent) => ev.getType() === EventType.GroupCallMemberPrefix || ev.getType() === EventType.RTCMembershipStable;
const isInCall = (ev: MatrixEvent) => {
  const c = ev.getContent();
  return !!(c.application || c.memberships?.length) && !c.left_reason;
};
/** The same for LiveKit calls, where people coming and going tell how it went. */
function ringSummary(ev: MatrixEvent, room: Room): CallSummary {
  const outgoing = ev.getSender() === room.myUserId;
  const video = isVideoRing(ev);
  const noun = video ? "video call" : "call";
  const events = room.getLiveTimeline().getEvents();
  let answered: MatrixEvent | undefined;
  let ended: MatrixEvent | undefined;
  let declined = false;
  for (let i = events.indexOf(ev) + 1; i > 0 && i < events.length && !ended; i++) {
    const e = events[i]!;
    if (isCallEvent(e)) break; // The next call.
    if (e.getType() === EventType.RTCDecline && e.getContent()["m.relates_to"]?.event_id === ev.getId()) declined = true;
    if (!isCallMembership(e)) continue;
    if (!isInCall(e)) ended = e;
    else if (e.getSender() !== ev.getSender()) answered ??= e;
  }
  const direction = outgoing ? "Outgoing" : "Incoming";
  if (answered) {
    const secs = ended && Math.max(0, Math.round((ended.getTs() - answered.getTs()) / 1000));
    return { text: translate(`${direction} ${noun}`) + (secs === undefined ? "" : ` (${formatCallDuration(secs)})`), video, missed: false, outgoing };
  }
  if (declined) return { text: translate(`Declined ${noun}`), video, missed: !outgoing, outgoing };
  const expired = Date.now() - ev.getTs() > ((ev.getContent().lifetime as number) ?? 60_000);
  if (ended || expired) return { text: outgoing ? translate(`Cancelled ${noun}`) : translate(`Missed ${noun}`), video, missed: !outgoing, outgoing };
  return { text: `${translate(`${direction} ${noun}`)}…`, video, missed: false, outgoing };
}

export function callSummary(ev: MatrixEvent, room: Room): CallSummary {
  if (isRing(ev)) return ringSummary(ev, room);
  const c = ev.getContent();
  const outgoing = ev.getSender() === room.myUserId;
  const video = typeof c.offer?.sdp === "string" && c.offer.sdp.includes("m=video");
  const callId = c.call_id as string;
  // Search near the invite: answers and hangups follow it closely.
  const events = room.getLiveTimeline().getEvents();
  let answered: MatrixEvent | undefined;
  let ended: MatrixEvent | undefined;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.getContent().call_id !== callId) continue;
    if (e.getType() === EventType.CallAnswer) answered = e;
    if (e.getType() === EventType.CallHangup || e.getType() === EventType.CallReject) ended = e;
    if (e === ev) break;
  }
  const noun = video ? "video call" : "call";
  if (answered && ended) {
    const secs = Math.max(0, Math.round((ended.getTs() - answered.getTs()) / 1000));
    return { text: `${translate(`${outgoing ? "Outgoing" : "Incoming"} ${noun}`)} (${formatCallDuration(secs)})`, video, missed: false, outgoing };
  }
  if (answered) return { text: translate(`${outgoing ? "Outgoing" : "Incoming"} ${noun}`), video, missed: false, outgoing };
  if (ended?.getType() === EventType.CallReject) return { text: translate(`Declined ${noun}`), video, missed: !outgoing, outgoing };
  const expired = Date.now() - ev.getTs() > ((c.lifetime as number) ?? 60_000);
  if (ended || expired) return { text: outgoing ? translate(`Cancelled ${noun}`) : translate(`Missed ${noun}`), video, missed: !outgoing, outgoing };
  return { text: `${translate(`${outgoing ? "Outgoing" : "Incoming"} ${noun}`)}…`, video, missed: false, outgoing };
}

function formatCallDuration(secs: number): string {
  if (secs < 60) return tr`${secs} sec`;
  const m = Math.round(secs / 60);
  return m < 60 ? tr`${m} min` : tr`${Math.floor(m / 60)} h ${m % 60} min`;
}

/** Text for the small centred notices ("Ann joined the group"). Null means the event isn't shown at all. */
/** A new chat gets its name, photo, encryption and first people one event at a time. That it was created says it all. */
function isSetup(ev: MatrixEvent, room: Room): boolean {
  const create = room.currentState.getStateEvents(EventType.RoomCreate, "");
  if (!create || ev === create || ev.getSender() !== create.getSender() || ev.getTs() - create.getTs() > 10_000) return false;
  switch (ev.getType()) {
    case EventType.RoomMember:
      return ev.getContent().membership !== "leave" && (ev.getStateKey() === ev.getSender() || !!ev.getContent().is_direct);
    case EventType.RoomName:
    case EventType.RoomTopic:
    case EventType.RoomAvatar:
    case EventType.RoomEncryption:
      return !Object.keys(ev.getPrevContent()).length;
    default:
      return false;
  }
}
export function serviceText(ev: MatrixEvent, room: Room): string | null {
  if (!ev.isState()) return ev.getType() === GROUP_CALL_NOTIFY ? tr`${memberName(room, ev.getSender())} started a group call` : null;
  const who = memberName(room, ev.getSender());
  const c = ev.getContent();
  const prev = ev.getPrevContent();
  if (isSetup(ev, room)) return null;
  switch (ev.getType()) {
    case EventType.RoomCreate: {
      const by = ev.getSender() === room.myUserId ? tr`You` : who;
      const name = room.currentState.getStateEvents(EventType.RoomName, "")?.getContent().name as string | undefined;
      return name ? tr`${by} created “${name}”` : tr`${by} started the chat`;
    }
    case EventType.RoomName:
      return c.name ? tr`${who} changed the name to “${c.name}”` : tr`${who} removed the name`;
    case EventType.RoomTopic:
      return c.topic ? tr`${who} changed the description` : tr`${who} removed the description`;
    case EventType.RoomAvatar:
      return c.url ? tr`${who} updated the photo` : tr`${who} removed the photo`;
    case EventType.RoomEncryption:
      return tr`Messages here are end-to-end encrypted`;
    case EventType.RoomTombstone:
      return tr`This chat was upgraded`;
    case EventType.RoomPinnedEvents: {
      const now = (c.pinned as string[] | undefined) ?? [];
      const before = (prev.pinned as string[] | undefined) ?? [];
      const added = now.find((id) => !before.includes(id));
      if (!added) return null;
      const target = room.findEventById(added);
      return target && !target.isRedacted() ? tr`${who} pinned “${truncate(summarize(target, room), 40)}”` : tr`${who} pinned a message`;
    }
    case EventType.RoomJoinRules:
      if (!prev.join_rule || prev.join_rule === c.join_rule) return null;
      return c.join_rule === "public" ? tr`${who} made the chat public` : tr`${who} made the chat private`;
    case "m.room.retention":
    case "org.matrix.msc1763.retention":
      return c.max_lifetime ? tr`${who} turned on auto-delete` : tr`${who} turned off auto-delete`;
    case EventType.RoomMember:
      return memberText(ev, room, who);
    default:
      return null;
  }
}

/** Who came in with this, or null if it's about something else. */
export const joinedBy = (ev: MatrixEvent, room: Room): string | null =>
  ev.getType() === EventType.RoomMember && ev.getContent().membership === "join" && ev.getPrevContent().membership !== "join" ? personIn(ev, room) : null;
const personIn = (ev: MatrixEvent, room: Room): string =>
  (ev.getContent().displayname as string) || (ev.getPrevContent().displayname as string) || memberName(room, ev.getStateKey()!);

function memberText(ev: MatrixEvent, room: Room, who: string): string | null {
  const c = ev.getContent();
  const prev = ev.getPrevContent();
  const targetId = ev.getStateKey()!;
  const self = targetId === ev.getSender();
  const target = personIn(ev, room);
  switch (c.membership) {
    case "join":
      if (prev.membership === "join") return null; // Profile changes are noise.
      return tr`${target} joined`;
    case "invite":
      return tr`${who} invited ${target}`;
    case "knock":
      return tr`${target} asked to join`;
    case "ban":
      return tr`${who} banned ${target}`;
    case "leave":
      if (prev.membership === "ban") return tr`${who} unbanned ${target}`;
      if (prev.membership === "invite") return self ? tr`${target} declined the invitation` : tr`${who} withdrew ${target}'s invitation`;
      if (prev.membership === "knock") return self ? null : tr`${who} declined ${target}'s request`;
      return self ? tr`${target} left` : tr`${who} removed ${target}`;
    default:
      return null;
  }
}

export function truncate(s: string, n: number): string {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length > n ? `${flat.slice(0, n - 1).trimEnd()}…` : flat;
}

/** Servers forget after a while what they've been sent, and a late second try could then arrive twice. */
const RESUME_MS = 30 * 60_000;
/** Not sent because of the network or a restart. It goes out by itself, see unsent.ts. What the server refused doesn't. */
export function waitsForNetwork(ev: MatrixEvent): boolean {
  if (ev.status !== EventStatus.NOT_SENT || Date.now() - ev.getTs() > RESUME_MS) return false;
  const e = ev.error as { name?: string; httpStatus?: number } | null | undefined;
  // Encryption for a chat gets ready a moment after the chat itself.
  if (/unconfigured room/.test(String(ev.error))) return true;
  return !e || e.name === "ConnectionError" || (e.httpStatus ?? 0) >= 500 || e.httpStatus === 429;
}

export type SendState = "sending" | "failed" | "sent" | "read";
export function sendState(ev: MatrixEvent, readByOthers: boolean): SendState {
  const s = ev.getAssociatedStatus();
  if (s === EventStatus.NOT_SENT && waitsForNetwork(ev.replacingEvent()?.status === EventStatus.NOT_SENT ? ev.replacingEvent()! : ev)) return "sending";
  if (s === EventStatus.NOT_SENT || s === EventStatus.CANCELLED) return "failed";
  if (s !== null && s !== EventStatus.SENT) return "sending";
  return readByOthers ? "read" : "sent";
}

/** Latest version of an edited message. */
export function currentContent(ev: MatrixEvent): Record<string, any> {
  return ev.getContent();
}
export const isEdited = (ev: MatrixEvent) => !!ev.replacingEventId();

export function replyTargetId(ev: MatrixEvent): string | undefined {
  const rel = ev.getWireContent()["m.relates_to"] as { is_falling_back?: boolean; "m.in_reply_to"?: { event_id?: string } } | undefined;
  if (rel?.is_falling_back) return undefined; // Thread fallback, not a real reply.
  return ev.replyEventId;
}
