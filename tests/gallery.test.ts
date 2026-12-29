import { MatrixEvent, type Room } from "matrix-js-sdk";
import { expect, test } from "vitest";
import { albumRows } from "@/features/chat/content";
import { captionOf, summarize } from "@/matrix/events";
import { GALLERY, galleryItems, piecesOf, wholeOf } from "@/matrix/gallery";
import { together, type Attachment } from "@/matrix/messages";

const photo = { itemtype: "m.image", body: "a.png", url: "mxc://hs/a", info: { w: 4, h: 3 } };
const video = { ...photo, itemtype: "m.video", body: "b.mp4" };
const file = { ...photo, itemtype: "m.file", body: "c.pdf" };
const room = { getMember: () => null } as unknown as Room;
const gallery = (itemtypes: unknown, body = "", msgtype = GALLERY) =>
  new MatrixEvent({ type: "m.room.message", event_id: "$1", room_id: "!r", sender: "@a:b.c", origin_server_ts: 5, content: { msgtype, body, itemtypes } });

test("each photo of a gallery works like a message of its own", () => {
  for (const type of [GALLERY, "m.gallery"]) {
    const ev = gallery([photo, video], "Lake", type);
    const pieces = piecesOf(ev);
    expect(pieces.map((p) => [p.getId(), p.getContent().msgtype, p.getSender(), p.getTs()])).toEqual([["$1~0", "m.image", "@a:b.c", 5], ["$1~1", "m.video", "@a:b.c", 5]]);
    expect(pieces.map(wholeOf)).toEqual([ev, ev]);
    expect(piecesOf(ev)).toBe(pieces);
    expect(captionOf(ev.getContent())).toBe("Lake");
  }
  const single = new MatrixEvent({ type: "m.room.message", event_id: "$2", content: { msgtype: "m.image", body: "a.png" } });
  expect(piecesOf(single)).toEqual([single]);
  expect(wholeOf(single)).toBe(single);
});

test("what isn't a file is left out", () => {
  expect(galleryItems({ msgtype: GALLERY, itemtypes: [null, "x", { itemtype: "m.text", body: "x" }, { ...photo, msgtype: "m.text", "m.relates_to": {} }] })).toEqual([{ msgtype: "m.image", body: "a.png", url: photo.url, info: photo.info }]);
  for (const broken of [undefined, "x", {}, []]) expect(piecesOf(gallery(broken))).toHaveLength(1);
  expect(galleryItems({ msgtype: GALLERY, itemtypes: Array(5000).fill(photo) })).toHaveLength(100);
});

test("says in a line what was sent", () => {
  const said = (items: unknown, body?: string) => summarize(gallery(items, body), room);
  expect(said([photo, photo, photo])).toBe("🖼 3 photos");
  expect(said([video, video])).toBe("📹 2 videos");
  expect(said([photo, video])).toBe("🖼 2 photos and videos");
  expect(said([photo, file])).toBe("📎 2 files");
  expect(said([])).toBe("🖼 Album");
  expect(said([photo, photo], "At the lake")).toBe("🖼 At the lake");
});

test("photos next to each other go out together, files on their own", () => {
  const of = (kinds: string) => together([...kinds].map((k) => ({ as: k === "p" ? "photo" : k === "v" ? "video" : "file" }) as Attachment)).map((m) => m.length);
  expect(of("ppv")).toEqual([3]);
  expect(of("ppfpp")).toEqual([2, 1, 2]);
  expect(of("ff")).toEqual([1, 1]);
  expect(of("p".repeat(70))).toEqual([30, 30, 10]);
});

test("no photo is left alone in a row, however many there are", () => {
  const rows = (n: number) => albumRows(Array.from({ length: n })).map((r) => r.length);
  expect([1, 2, 3, 4, 5, 7, 10].map(rows)).toEqual([[1], [2], [1, 2], [2, 2], [2, 3], [2, 2, 3], [2, 2, 3, 3]]);
  for (let n = 4; n <= 100; n++) {
    expect(rows(n).reduce((a, b) => a + b)).toBe(n);
    expect(Math.min(...rows(n))).toBe(n === 2 ? 2 : Math.min(...rows(n), 3));
    expect(rows(n)).not.toContain(1);
  }
});
