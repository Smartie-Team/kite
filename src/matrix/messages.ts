import { tr } from "@/i18n";
import { fileNameOf } from "./events";
import { encode as blurhashEncode } from "blurhash";
import {
  EventType,
  M_POLL_END,
  M_POLL_KIND_DISCLOSED,
  M_POLL_KIND_UNDISCLOSED,
  M_POLL_RESPONSE,
  M_POLL_START,
  MsgType,
  RelationType,
  type MatrixEvent,
  type Room,
} from "matrix-js-sdk";
import { makeLocationContent } from "matrix-js-sdk/lib/content-helpers";
import { create } from "zustand";
import { KEYS } from "@/config";
import { getSettings } from "@/settings";
import { rememberScheduled, scheduledText } from "@/drafts";
import { wordsToText, type Word } from "@/speech/protocol";
import { getClient } from "./client";
import { stripReplyFallback } from "./events";
import { formatMessage, type CustomEmoji, type Mention } from "./format";
import { GALLERY, isGallery } from "./gallery";
import { encryptAttachment } from "./media";
import { mustEncrypt } from "./sdkFixes";

type Content = Record<string, any>;

export interface SendTarget {
  roomId: string;
  threadId?: string | null;
}
export interface ComposeOptions extends SendTarget {
  replyTo?: MatrixEvent | null;
  mentions?: Mention[];
  emoji?: CustomEmoji[];
  /** For attachments: when the server should send them. They're uploaded right away. */
  sendAt?: number;
}

export function threadRelation(roomId: string, threadId: string, inReplyTo?: string): Content {
  // Clients without threads show the message as a reply to the latest one. A message that is still on its way has no
  // ID others know, and the SDK refuses to send anything that points at it.
  const thread = getClient().getRoom(roomId)?.getThread(threadId);
  const known = thread?.replyToEvent?.getId();
  const latest = known?.startsWith("$") ? known
    : thread?.liveTimeline.getEvents().findLast((e) => e.getId()?.startsWith("$") && e.isRelation(RelationType.Thread))?.getId() ?? threadId;
  return { rel_type: RelationType.Thread, event_id: threadId, is_falling_back: !inReplyTo, "m.in_reply_to": { event_id: inReplyTo ?? latest } };
}
function relation(o: ComposeOptions): Content {
  const inReplyTo = o.replyTo?.getId();
  if (o.threadId) {
    return { "m.relates_to": threadRelation(o.roomId, o.threadId, inReplyTo) };
  }
  return inReplyTo ? { "m.relates_to": { "m.in_reply_to": { event_id: inReplyTo } } } : {};
}

function mentionsOf(o: ComposeOptions, userIds: string[] = [], room = false): Content {
  const ids = new Set(userIds);
  const author = o.replyTo?.getSender();
  if (author && author !== getClient().getUserId()) ids.add(author);
  return { "m.mentions": { ...(ids.size ? { user_ids: [...ids] } : {}), ...(room ? { room: true } : {}) } };
}

export function textContent(text: string, o: ComposeOptions): Content {
  let msgtype: string = MsgType.Text;
  let source = text;
  if (/^\/me\s/.test(source)) {
    msgtype = MsgType.Emote;
    source = source.slice(4);
  }
  const f = formatMessage(source, o.mentions, o.emoji);
  return {
    msgtype,
    body: f.body,
    ...(f.html ? { format: "org.matrix.custom.html", formatted_body: f.html } : {}),
    ...mentionsOf(o, f.userIds, f.room),
    ...relation(o),
  };
}

const send = (o: SendTarget, type: string, content: Content) =>
  getClient().sendEvent(o.roomId, o.threadId ?? null, type as never, content as never);

export async function sendText(text: string, o: ComposeOptions): Promise<void> {
  if (!text.trim()) return;
  await send(o, EventType.RoomMessage, textContent(text, o));
}

export async function editMessage(ev: MatrixEvent, text: string, mentions: Mention[] = [], emoji: CustomEmoji[] = []): Promise<void> {
  const old = ev.getContent();
  const f = formatMessage(text, mentions, emoji);
  const isMedia = [MsgType.Image, MsgType.Video, MsgType.File, MsgType.Audio].includes(old.msgtype as MsgType);
  const html = f.html ? { format: "org.matrix.custom.html", formatted_body: f.html } : {};
  let next: Content;
  if (isMedia) {
    const { "m.relates_to": _r, format: _f, formatted_body: _h, ...rest } = old;
    const filename = (old.filename as string | undefined) ?? (old.body as string);
    next = { ...rest, filename, body: f.body || filename, ...(f.body ? html : {}) };
  } else if (isGallery(old)) {
    const { "m.relates_to": _r, format: _f, formatted_body: _h, ...rest } = old;
    next = { ...rest, body: f.body, ...html };
  } else next = { msgtype: old.msgtype, body: f.body, ...html };
  next["m.mentions"] = { ...(f.userIds.length ? { user_ids: f.userIds } : {}), ...(f.room ? { room: true } : {}) };
  await send({ roomId: ev.getRoomId()!, threadId: ev.threadRootId === ev.getId() ? null : ev.threadRootId }, EventType.RoomMessage, {
    ...next,
    // The files of a gallery are in the new content already, and twice might be more than fits into an event.
    ...(isGallery(old) ? { itemtypes: [] } : {}),
    body: `* ${next.body}`,
    ...(next.formatted_body ? { formatted_body: `* ${next.formatted_body}` } : {}),
    "m.mentions": {}, // Edits shouldn't notify people again.
    "m.new_content": next,
    "m.relates_to": { rel_type: RelationType.Replace, event_id: ev.getId() },
  });
}

/** For photos sent together it goes on the last one, which has the caption. */
export async function toggleReaction(room: Room, album: MatrixEvent[], key: string): Promise<void> {
  const client = getClient();
  const mine = album.flatMap((ev) => room.relations.getChildEventsForEvent(ev.getId()!, RelationType.Annotation, EventType.Reaction)?.getRelations() ?? [])
    .filter((r) => r.getSender() === client.getUserId() && !r.isRedacted() && r.getRelation()?.key === key);
  const ev = album.at(-1)!;
  if (mine.length) await Promise.all(mine.map((r) => client.redactEvent(room.roomId, r.getId()!)));
  else {
    await send({ roomId: room.roomId }, EventType.Reaction, {
      "m.relates_to": { rel_type: RelationType.Annotation, event_id: ev.getId(), key },
    });
  }
}

export async function deleteMessages(events: MatrixEvent[], reason?: string): Promise<void> {
  const client = getClient();
  for (const ev of events) {
    if (ev.status === "not_sent" || ev.status === "queued") client.cancelPendingEvent(ev);
    else await client.redactEvent(ev.getRoomId()!, ev.getId()!, undefined, reason ? { reason } : undefined);
  }
}

export async function setPinnedMessage(room: Room, eventId: string, pinned: boolean): Promise<void> {
  const current = pinnedIds(room);
  const next = pinned ? [...current.filter((id) => id !== eventId), eventId] : current.filter((id) => id !== eventId);
  await getClient().sendStateEvent(room.roomId, EventType.RoomPinnedEvents, { pinned: next }, "");
}
export function pinnedIds(room: Room): string[] {
  const ids: unknown = room.currentState.getStateEvents(EventType.RoomPinnedEvents, "")?.getContent().pinned;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
}

/** Forwards by re-sending content, dropping relations. Encrypted media keeps its keys, so nothing is re-uploaded. */
export async function forwardMessages(events: MatrixEvent[], roomIds: string[], opts: { hideSender?: boolean; comment?: string } = {}): Promise<void> {
  const client = getClient();
  for (const roomId of roomIds) {
    if (opts.comment?.trim()) await sendText(opts.comment, { roomId });
    for (const ev of events) {
      if (ev.isRedacted() || ev.isDecryptionFailure()) continue;
      const { "m.relates_to": _rel, "m.new_content": _new, "m.mentions": _m, ...content } = ev.getContent();
      if (typeof content.body === "string") content.body = stripReplyFallback(content.body);
      if (typeof content.formatted_body === "string") content.formatted_body = content.formatted_body.replace(/<mx-reply>[\s\S]*?<\/mx-reply>/gi, "");
      const original = (content[KEYS.forwarded] ?? content[KEYS.moved]) as object | undefined;
      delete content[KEYS.moved];
      if (!opts.hideSender) {
        const sender = ev.getSender()!;
        content[KEYS.forwarded] = original ?? { user_id: sender, name: client.getRoom(ev.getRoomId())?.getMember(sender)?.rawDisplayName ?? sender };
      } else delete content[KEYS.forwarded];
      await send({ roomId }, ev.getType(), { ...content, "m.mentions": {} });
    }
  }
}

/** Sends files from other messages once more. They're on the server already, so nothing is uploaded. */
export async function sendAgain(events: MatrixEvent[], caption: string, o: ComposeOptions): Promise<void> {
  for (const [i, ev] of events.entries()) {
    const { "m.relates_to": _rel, "m.new_content": _new, "m.mentions": _m, format: _f, formatted_body: _h, [KEYS.forwarded]: _w, [KEYS.moved]: _v, ...content } = ev.getContent();
    const f = formatMessage(i === events.length - 1 ? caption : "", o.mentions, o.emoji);
    const to = i ? { ...o, replyTo: null } : o;
    await send(to, EventType.RoomMessage, {
      ...content,
      filename: fileNameOf(content),
      body: f.body || fileNameOf(content),
      ...(f.html ? { format: "org.matrix.custom.html", formatted_body: f.html } : {}),
      ...mentionsOf(to, f.userIds, f.room),
      ...relation(to),
    });
  }
}

/* ---------- polls, location ---------- */

export async function sendPoll(o: SendTarget, poll: { question: string; answers: string[]; multiple: boolean; anonymous: boolean }): Promise<void> {
  const answers = poll.answers.map((text) => ({ id: crypto.randomUUID(), "org.matrix.msc1767.text": text }));
  const fallback = `${poll.question}\n${poll.answers.map((a, i) => `${i + 1}. ${a}`).join("\n")}`;
  await send(o, M_POLL_START.altName, {
    [M_POLL_START.altName]: {
      question: { "org.matrix.msc1767.text": poll.question, body: poll.question, msgtype: "m.text" },
      kind: poll.anonymous ? M_POLL_KIND_UNDISCLOSED.altName : M_POLL_KIND_DISCLOSED.altName,
      max_selections: poll.multiple ? answers.length : 1,
      answers,
    },
    "org.matrix.msc1767.text": fallback,
    ...(o.threadId ? relation({ ...o }) : {}),
  });
}
export async function votePoll(ev: MatrixEvent, answerIds: string[]): Promise<void> {
  await send({ roomId: ev.getRoomId()! }, M_POLL_RESPONSE.altName, {
    [M_POLL_RESPONSE.altName]: { answers: answerIds },
    "m.relates_to": { rel_type: RelationType.Reference, event_id: ev.getId() },
  });
}
export async function endPoll(ev: MatrixEvent): Promise<void> {
  await send({ roomId: ev.getRoomId()! }, M_POLL_END.altName, {
    [M_POLL_END.altName]: {},
    "org.matrix.msc1767.text": "The poll has ended.",
    "m.relates_to": { rel_type: RelationType.Reference, event_id: ev.getId() },
  });
}

export async function sendLocation(o: ComposeOptions, lat: number, lon: number, own: boolean): Promise<void> {
  const uri = `geo:${lat.toFixed(6)},${lon.toFixed(6)}`;
  const content = makeLocationContent(undefined, uri, Date.now(), undefined, (own ? "m.self" : "m.pin") as never);
  await send(o, EventType.RoomMessage, { ...content, ...relation(o) });
}

/* ---------- stickers and GIFs ---------- */

export async function sendSticker(o: ComposeOptions, sticker: { mxc: string; body: string; info?: Content }): Promise<void> {
  await send(o, EventType.Sticker, { body: sticker.body, url: sticker.mxc, info: sticker.info ?? {}, ...relation(o) });
}

/* ---------- attachments ---------- */

export interface Attachment {
  id: string;
  file: File;
  /** "photo" shows inline and may be recompressed. "file" is sent byte for byte. */
  as: "photo" | "video" | "audio" | "voice" | "round" | "file";
  previewUrl?: string;
  spoiler?: boolean;
  /** Fetches the file when its turn to be sent comes. Until then `file` is only a stand-in. */
  load?: () => Promise<File>;
  waveform?: number[];
  durationMs?: number;
  /** What was said in a voice message, if it goes along as text. */
  words?: Word[];
}
export function attachmentFrom(file: File, asFile = false): Attachment {
  const kind = asFile ? "file"
    : /^image\/(png|jpe?g|gif|webp|avif|heic|heif)$/.test(file.type) ? "photo"
    : /^video\//.test(file.type) ? "video"
    : /^audio\//.test(file.type) ? "audio"
    : "file";
  return { id: crypto.randomUUID(), file, as: kind, previewUrl: kind === "photo" || kind === "video" ? URL.createObjectURL(file) : undefined };
}

export interface PendingUpload {
  id: string;
  roomId: string;
  threadId: string | null;
  attachment: Attachment;
  caption: string;
  progress: number;
  error: string | null;
  abort: AbortController;
  startedAt: number;
  /** The same for photos that go out as one message. */
  batch?: string;
}
export const useUploads = create<{ uploads: PendingUpload[] }>(() => ({ uploads: [] }));
const patchUpload = (id: string, patch: Partial<PendingUpload>) =>
  useUploads.setState((s) => ({ uploads: s.uploads.map((u) => (u.id === id ? { ...u, ...patch } : u)) }));
const dropUpload = (id: string) => useUploads.setState((s) => ({ uploads: s.uploads.filter((u) => u.id !== id) }));

const jobs = new Map<string, () => Promise<void>>();

/** An event holds 64 KB, which is about 60 photos in an encrypted chat. This leaves room for a long caption. */
const MOST_IN_ONE = 30;
/** Photos and videos next to each other go out as one message. */
export function together(attachments: Attachment[]): Attachment[][] {
  const out: Attachment[][] = [];
  const visual = (a: Attachment) => a.as === "photo" || a.as === "video";
  for (const a of attachments) {
    const last = out.at(-1);
    if (last && visual(a) && visual(last[0]!) && last.length < MOST_IN_ONE) last.push(a);
    else out.push([a]);
  }
  return out;
}

export async function sendAttachments(attachments: Attachment[], caption: string, o: ComposeOptions): Promise<void> {
  const messages = getSettings().albums ? together(attachments) : attachments.map((a) => [a]);
  const items = messages.flatMap((files, i) => {
    const batch = files.length > 1 ? crypto.randomUUID() : undefined;
    // A moment apart, so the server keeps the order of scheduled ones too.
    const mine = { ...o, ...(o.sendAt ? { sendAt: o.sendAt + i * 300 } : {}), ...(i ? { replyTo: null } : {}) };
    const ups = files.map((attachment): PendingUpload => ({
      id: attachment.id,
      roomId: o.roomId,
      threadId: o.threadId ?? null,
      attachment,
      caption: i === messages.length - 1 ? caption : "",
      progress: 0,
      error: null,
      abort: new AbortController(),
      startedAt: Date.now(),
      batch,
    }));
    const job = batch ? galleryJob(batch, ups[0]!.caption, mine) : () => runUpload(ups[0]!, mine);
    for (const u of ups) jobs.set(u.id, job);
    return ups;
  });
  useUploads.setState((s) => ({ uploads: [...s.uploads, ...items] }));
  // One at a time keeps the order the user chose. All photos of a gallery have the same job.
  for (const job of new Set(items.map((u) => jobs.get(u.id)))) await job?.();
}

/** Uploads the photos of one message, then sends it. Run again, it goes on where it stopped. */
function galleryJob(batch: string, caption: string, o: ComposeOptions): () => Promise<void> {
  const ready = new Map<string, Content>();
  let running = false;
  const left = () => useUploads.getState().uploads.filter((u) => u.batch === batch);
  return async () => {
    if (running) return;
    running = true;
    let u: PendingUpload | undefined;
    try {
      while ((u = left().find((x) => !ready.has(x.id)))) {
        const { id, abort } = u;
        try {
          const a = await fetched(u);
          if (!abort.signal.aborted) ready.set(id, await uploadMedia(a, o, abort, (progress) => patchUpload(id, { progress })));
          patchUpload(id, { progress: 1 });
        } catch (e) {
          // Taken out by hand. The others still go.
          if (!abort.signal.aborted) throw e;
        }
      }
      const all = left();
      u = all.at(-1);
      if (!u) return;
      const files = all.map((x) => ready.get(x.id)!);
      const content = files.length === 1 ? captioned(files[0]!, caption, o) : galleryOf(files, caption, o);
      if (o.sendAt) await scheduleContent(content, o, o.sendAt);
      const sent = o.sendAt ? null : send(o, EventType.RoomMessage, content);
      for (const x of all) finish(x);
      u = undefined;
      await sent;
    } catch (e) {
      if (u) patchUpload(u.id, { error: uploadError(e) });
    } finally {
      running = false;
    }
  };
}
/** The way Element X writes it (MSC4274). */
function galleryOf(files: Content[], caption: string, o: ComposeOptions): Content {
  const f = formatMessage(caption, o.mentions, o.emoji);
  return {
    msgtype: GALLERY,
    body: f.body,
    ...(f.html ? { format: "org.matrix.custom.html", formatted_body: f.html } : {}),
    itemtypes: files.map(({ msgtype, ...rest }) => ({ itemtype: msgtype, ...rest })),
    ...mentionsOf(o, f.userIds, f.room),
    ...relation(o),
  };
}
/** The SDK's own copy of the message takes over from here. */
function finish(u: PendingUpload): void {
  jobs.delete(u.id);
  dropUpload(u.id);
  if (u.attachment.previewUrl) setTimeout(() => URL.revokeObjectURL(u.attachment.previewUrl!), 60_000);
}
/** The file itself, which may have to be read from the photo library first. */
async function fetched(u: PendingUpload): Promise<Attachment> {
  const { load, ...rest } = u.attachment;
  if (!load) return u.attachment;
  const attachment = { ...rest, file: await load() };
  if (!u.abort.signal.aborted) patchUpload(u.id, { attachment });
  return (u.attachment = attachment);
}

export function retryUpload(id: string): void {
  patchUpload(id, { error: null, progress: 0 });
  void jobs.get(id)?.();
}
export function cancelUpload(id: string): void {
  const u = useUploads.getState().uploads.find((x) => x.id === id);
  const job = jobs.get(id);
  u?.abort.abort();
  jobs.delete(id);
  dropUpload(id);
  // It may have been the one that kept the others waiting.
  if (u?.batch && u.error) void job?.();
}

async function runUpload(u: PendingUpload, o: ComposeOptions): Promise<void> {
  try {
    const a = await fetched(u);
    if (u.abort.signal.aborted) return;
    const media = await uploadMedia(a, o, u.abort, (p) => patchUpload(u.id, { progress: p }));
    if (u.abort.signal.aborted) return;
    const content = captioned(media, u.caption, o, a.as === "voice" ? a.words : undefined);
    // Scheduling leaves no message behind that could show an error, so the upload stays until the server has agreed.
    if (o.sendAt) await scheduleContent(content, o, o.sendAt);
    const sent = o.sendAt ? null : send(o, EventType.RoomMessage, content);
    finish(u);
    await sent;
  } catch (e) {
    if (u.abort.signal.aborted) return;
    patchUpload(u.id, { error: uploadError(e) });
  }
}

export const TOO_FAR = tr`Your server doesn't allow scheduling that far ahead`;
export const tooFarAhead = (e: unknown): boolean => (e as { data?: { "org.matrix.msc4140.errcode"?: string } }).data?.["org.matrix.msc4140.errcode"] === "M_MAX_DELAY_EXCEEDED";
function uploadError(e: unknown): string {
  const code = (e as { errcode?: string }).errcode;
  if (code === "M_TOO_LARGE") return tr`This file is too large for your server`;
  if (tooFarAhead(e)) return TOO_FAR;
  return e instanceof Error ? e.message : tr`Upload failed`;
}

/** Times for the words, unless the text was changed or it would take too much of the 64 KB a message can have. */
export function timedWords(words: Word[] | undefined, text: string): Content {
  if (!words?.length || wordsToText(words) !== text) return {};
  // Whole milliseconds: Matrix allows no fractions, and servers turn such a message away.
  const compact = words.map((w) => [w.text, Math.round(w.start * 1000), Math.round(w.end * 1000), ...(w.join ? [1] : [])]);
  return JSON.stringify(compact).length < 20_000 ? { [KEYS.transcript]: { words_ms: compact } } : {};
}

/** A file that is uploaded already, with the words that go along and what it answers to. */
function captioned(media: Content, caption: string, o: ComposeOptions, words?: Word[]): Content {
  const f = formatMessage(caption, o.mentions, o.emoji);
  return {
    ...media,
    body: f.body || media.body,
    ...(f.html ? { format: "org.matrix.custom.html", formatted_body: f.html } : {}),
    ...timedWords(words, f.body),
    ...mentionsOf(o, f.userIds, f.room),
    ...relation(o),
  };
}

/** Uploads a file and describes it the way a message does: what it is, its name and size, and where it lies. */
async function uploadMedia(a: Attachment, o: ComposeOptions, abort: AbortController, onProgress: (p: number) => void): Promise<Content> {
  const client = getClient();
  const room = client.getRoom(o.roomId);
  const encrypted = !room || (await mustEncrypt(client, room));
  const limit = (await client.getMediaConfig(true).catch(() => null))?.["m.upload.size"];

  let blob: Blob = a.file;
  let name = a.file.name || "file";
  const info: Content = {};
  let thumb: { blob: Blob; w: number; h: number } | null = null;
  let msgtype: string = MsgType.File;

  if (a.as === "photo") {
    msgtype = MsgType.Image;
    const p = await preparePhoto(a.file);
    blob = p.blob;
    if (blob.type !== a.file.type) name = name.replace(/\.\w+$/, "") + ".jpg";
    Object.assign(info, { w: p.w, h: p.h, "xyz.amorgan.blurhash": p.blurhash });
    thumb = p.thumb;
  } else if (a.as === "video" || a.as === "round") {
    msgtype = MsgType.Video;
    const v = await probeVideo(a.file).catch(() => null);
    if (v) {
      Object.assign(info, { w: v.w, h: v.h, duration: a.durationMs ?? v.durationMs, "xyz.amorgan.blurhash": v.blurhash });
      thumb = v.thumb;
    }
  } else if (a.as === "audio" || a.as === "voice") {
    msgtype = MsgType.Audio;
    info.duration = a.durationMs ?? (await probeAudio(a.file).catch(() => undefined));
  }
  info.mimetype = blob.type || "application/octet-stream";
  info.size = blob.size;
  if (limit && blob.size > limit) throw new Error(tr`Your server accepts files up to ${Math.floor(limit / 1024 / 1024)} MB`);

  const upload = async (data: Blob, filename: string, progress?: (p: number) => void) => {
    const opts = { abortController: abort, progressHandler: progress ? (p: { loaded: number; total: number }) => progress(p.total ? p.loaded / p.total : 0) : undefined };
    if (!encrypted) return { url: (await client.uploadContent(data, { ...opts, name: filename, type: data.type })).content_uri };
    const enc = await encryptAttachment(await data.arrayBuffer());
    const { content_uri } = await client.uploadContent(new Blob([enc.data]), { ...opts, includeFilename: false, type: "application/octet-stream" });
    return { file: { ...enc.file, url: content_uri } };
  };
  if (thumb) {
    const t = await upload(thumb.blob, "thumbnail.jpg");
    if (t.file) info.thumbnail_file = t.file;
    else info.thumbnail_url = t.url;
    info.thumbnail_info = { w: thumb.w, h: thumb.h, mimetype: thumb.blob.type, size: thumb.blob.size };
  }
  const media = await upload(blob, name, onProgress);

  return {
    msgtype,
    body: name,
    filename: name,
    info,
    ...media,
    ...(a.as === "voice"
      ? {
          "org.matrix.msc3245.voice": {},
          "org.matrix.msc1767.audio": { duration: Math.round(info.duration ?? 0), waveform: (a.waveform ?? []).map((v) => Math.round(v * 1024)) },
        }
      : {}),
    ...(a.as === "round" ? { [KEYS.roundVideo]: true } : {}),
    ...(a.spoiler ? { "page.codeberg.everypizza.msc4193.spoiler": true } : {}),
  };
}

const MAX_SIDE = 2560;
const THUMB_SIDE = 800;

function drawScaled(src: CanvasImageSource, w: number, h: number, max: number): { canvas: HTMLCanvasElement; w: number; h: number } {
  const k = Math.min(1, max / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * k));
  canvas.height = Math.max(1, Math.round(h * k));
  canvas.getContext("2d")!.drawImage(src, 0, 0, canvas.width, canvas.height);
  return { canvas, w: canvas.width, h: canvas.height };
}
const toBlob = (c: HTMLCanvasElement, type: string, q?: number) =>
  new Promise<Blob>((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error(tr`Could not process the image`))), type, q));
function hashOf(src: CanvasImageSource, w: number, h: number): string {
  const s = drawScaled(src, w, h, 32);
  const px = s.canvas.getContext("2d")!.getImageData(0, 0, s.w, s.h);
  return blurhashEncode(px.data, s.w, s.h, w >= h ? 4 : 3, w >= h ? 3 : 4);
}

/** Re-encodes photos: smaller, and without the GPS position cameras embed. */
async function preparePhoto(file: File): Promise<{ blob: Blob; w: number; h: number; thumb: { blob: Blob; w: number; h: number } | null; blurhash: string }> {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const { width: w, height: h } = bmp;
    const blurhash = hashOf(bmp, w, h);
    const animated = file.type === "image/gif" || (file.type === "image/webp" && file.size > 500_000);
    const mk = async () => {
      const t = drawScaled(bmp, w, h, THUMB_SIDE);
      return { blob: await toBlob(t.canvas, "image/jpeg", 0.8), w: t.w, h: t.h };
    };
    if (animated) return { blob: file, w, h, thumb: null, blurhash };
    // PNGs may be transparent or screenshots with fine text, so they stay lossless.
    if (file.type === "image/png" && file.size < 3_000_000) {
      const same = drawScaled(bmp, w, h, Math.max(w, h));
      return { blob: await toBlob(same.canvas, "image/png"), w, h, thumb: Math.max(w, h) > THUMB_SIDE ? await mk() : null, blurhash };
    }
    const full = drawScaled(bmp, w, h, MAX_SIDE);
    return { blob: await toBlob(full.canvas, "image/jpeg", 0.87), w: full.w, h: full.h, thumb: Math.max(w, h) > THUMB_SIDE ? await mk() : null, blurhash };
  } finally {
    bmp.close();
  }
}

async function probeVideo(file: File): Promise<{ w: number; h: number; durationMs: number; thumb: { blob: Blob; w: number; h: number }; blurhash: string }> {
  const url = URL.createObjectURL(file);
  const v = document.createElement("video");
  v.muted = true;
  v.playsInline = true;
  v.preload = "auto";
  try {
    await waitFor(v, "loadeddata", () => (v.src = url));
    if (Number.isFinite(v.duration) && v.duration > 0.2) await waitFor(v, "seeked", () => (v.currentTime = Math.min(0.5, v.duration / 2)));
    const t = drawScaled(v, v.videoWidth, v.videoHeight, THUMB_SIDE);
    return {
      w: v.videoWidth,
      h: v.videoHeight,
      durationMs: Number.isFinite(v.duration) ? Math.round(v.duration * 1000) : 0,
      thumb: { blob: await toBlob(t.canvas, "image/jpeg", 0.8), w: t.w, h: t.h },
      blurhash: hashOf(v, v.videoWidth, v.videoHeight),
    };
  } finally {
    v.removeAttribute("src");
    URL.revokeObjectURL(url);
  }
}
async function probeAudio(file: File): Promise<number | undefined> {
  const url = URL.createObjectURL(file);
  const a = new Audio();
  try {
    await waitFor(a, "loadedmetadata", () => (a.src = url));
    return Number.isFinite(a.duration) ? Math.round(a.duration * 1000) : undefined;
  } finally {
    URL.revokeObjectURL(url);
  }
}
function waitFor(el: HTMLMediaElement, event: string, start: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(tr`Could not read the media file`)), 10_000);
    el.addEventListener(event, () => (clearTimeout(timer), resolve()), { once: true });
    el.addEventListener("error", () => (clearTimeout(timer), reject(new Error(tr`Could not read the media file`))), { once: true });
    start();
  });
}

/* ---------- scheduled messages (MSC4140) ---------- */

export interface Scheduled {
  delayId: string;
  roomId: string;
  content: Content;
  sendAt: number;
}
/** MSC4140 renamed these fields between drafts. Servers send the old names, the new ones or both. */
interface DelayedPage {
  delayed_events?: DelayedEvent[];
  scheduled?: DelayedEvent[];
  next_batch?: string;
}
interface DelayedEvent {
  delay_id: string;
  room_id: string;
  type: string;
  content: Content;
  delay_ms?: number;
  delay?: number;
  delayed_since_ts?: number;
  running_since?: number;
}
export async function canSchedule(): Promise<boolean> {
  return getClient().doesServerSupportUnstableFeature("org.matrix.msc4140");
}
export async function scheduleText(text: string, o: ComposeOptions, sendAt: number): Promise<void> {
  if (sendAt - Date.now() < 5_000) return sendText(text, o);
  return scheduleContent(textContent(text, o), o, sendAt);
}
async function scheduleContent(content: Content, o: ComposeOptions, sendAt: number): Promise<void> {
  const delay = sendAt - Date.now();
  // A large video may take longer to upload than there was time.
  if (delay < 5_000) return void (await send(o, EventType.RoomMessage, content));
  const { delay_id } = await getClient()._unstable_sendDelayedEvent(o.roomId, { delay }, o.threadId ?? null, EventType.RoomMessage, content as never);
  rememberScheduled(getClient().getSafeUserId(), delay_id, content, sendAt);
}
export async function listScheduled(roomId: string): Promise<Scheduled[]> {
  const client = getClient();
  const out: Scheduled[] = [];
  let from: string | undefined;
  do {
    const res = (await client._unstable_getDelayedEvents("scheduled", undefined, from)) as DelayedPage;
    for (const e of res.delayed_events ?? res.scheduled ?? []) {
      if (e.room_id !== roomId || (e.type !== EventType.RoomMessage && e.type !== EventType.RoomMessageEncrypted)) continue;
      out.push({
        delayId: e.delay_id,
        roomId,
        content: scheduledText(client.getSafeUserId(), e.delay_id) ?? e.content,
        sendAt: (e.delayed_since_ts ?? e.running_since ?? 0) + (e.delay_ms ?? e.delay ?? 0),
      });
    }
    from = res.next_batch;
  } while (from);
  return out.sort((x, y) => x.sendAt - y.sendAt);
}
export async function cancelScheduled(id: string): Promise<void> {
  await getClient()._unstable_cancelScheduledDelayedEvent(id);
}
export async function sendScheduledNow(id: string): Promise<void> {
  await getClient()._unstable_sendScheduledDelayedEvent(id);
}
