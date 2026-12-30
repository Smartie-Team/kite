/**
 * Several photos and videos in one message, as Element X sends them (MSC4274). The rest of Kite works with messages
 * that have one file, so each file here is handed out as a message of its own that never leaves the device.
 */
import { plural, tr } from "@/i18n";
import { MatrixEvent } from "matrix-js-sdk";

type Content = Record<string, any>;

/** The name until the proposal is part of Matrix, and the one after that. */
export const GALLERY = "dm.filament.gallery";
const TYPES = new Set<unknown>([GALLERY, "m.gallery"]);
const ITEM_TYPES = new Set<unknown>(["m.image", "m.video", "m.audio", "m.file"]);
/** More than anyone can put into one event. Whoever sends more only wants to slow others down. */
const MOST = 100;

export const isGallery = (content: Content): boolean => TYPES.has(content.msgtype);
/** The files in a gallery, written as the content of a message with one file. */
export function galleryItems(content: Content): Content[] {
  if (!isGallery(content) || !Array.isArray(content.itemtypes)) return [];
  return (content.itemtypes as unknown[]).slice(0, MOST)
    .filter((i): i is Content => !!i && typeof i === "object" && ITEM_TYPES.has((i as Content).itemtype))
    .map(({ itemtype, msgtype: _m, "m.relates_to": _r, "m.new_content": _n, ...rest }) => ({ ...rest, msgtype: itemtype }));
}

const made = new WeakMap<object, MatrixEvent[]>();
const wholes = new WeakMap<MatrixEvent, MatrixEvent>();
/** What a message is made of: the files of a gallery, or the message itself. */
export function piecesOf(ev: MatrixEvent): MatrixEvent[] {
  const content = ev.getContent();
  if (ev.isRedacted() || !isGallery(content)) return [ev];
  let pieces = made.get(content);
  // A message gets another id once it's sent.
  if (!pieces || !pieces[0]?.getId()?.startsWith(`${ev.getId()}~`)) {
    pieces = galleryItems(content).map((c, i) => {
      const piece = new MatrixEvent({ event_id: `${ev.getId()}~${i}`, room_id: ev.getRoomId(), sender: ev.getSender()!, origin_server_ts: ev.getTs(), type: "m.room.message", content: c, unsigned: {} });
      wholes.set(piece, ev);
      return piece;
    });
    made.set(content, pieces);
  }
  return pieces.length ? pieces : [ev];
}
/** The message a file was sent in. */
export const wholeOf = (ev: MatrixEvent): MatrixEvent => wholes.get(ev) ?? ev;

/** What a gallery is called where it has no caption. */
export function galleryName(content: Content): string {
  const items = galleryItems(content);
  const n = items.length;
  const only = (type: string) => items.every((i) => i.msgtype === type);
  if (!n) return tr`🖼 Album`;
  if (only("m.image")) return `🖼 ${plural(n, "photo")}`;
  if (only("m.video")) return `📹 ${plural(n, "video")}`;
  if (items.every((i) => i.msgtype === "m.image" || i.msgtype === "m.video")) return tr`🖼 ${n} photos and videos`;
  return `📎 ${plural(n, "file")}`;
}
