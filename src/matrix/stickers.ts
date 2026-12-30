/** Sticker and custom emoji packs, using the MSC2545 format shared with other Matrix clients. */
import { tr } from "@/i18n";
import { savedGifsKey } from "./session";
import { type MatrixClient, type Room } from "matrix-js-sdk";
import { KEYS } from "@/config";
import { getClient } from "./client";

const ROOM_PACK = "im.ponies.room_emotes";
const USER_PACK = "im.ponies.user_emotes";
const PACK_ROOMS = "im.ponies.emote_rooms";

export interface PackImage {
  shortcode: string;
  mxc: string;
  body: string;
  info?: Record<string, unknown>;
  sticker: boolean;
  emoji: boolean;
}
export interface Pack {
  id: string;
  name: string;
  avatarMxc?: string;
  images: PackImage[];
}
interface RawPack {
  pack?: { display_name?: string; avatar_url?: string; usage?: string[] };
  images?: Record<string, { url?: string; body?: string; info?: Record<string, unknown>; usage?: string[] }>;
}

function parsePack(id: string, raw: RawPack, fallbackName: string): Pack | null {
  const packUsage = raw.pack?.usage?.length ? raw.pack.usage : ["emoticon", "sticker"];
  const images = Object.entries(raw.images ?? {}).flatMap(([shortcode, img]) => {
    if (!img?.url?.startsWith("mxc://")) return [];
    const usage = img.usage?.length ? img.usage : packUsage;
    return [{ shortcode, mxc: img.url, body: img.body ?? shortcode, info: img.info, sticker: usage.includes("sticker"), emoji: usage.includes("emoticon") }];
  });
  return images.length ? { id, name: raw.pack?.display_name ?? fallbackName, avatarMxc: raw.pack?.avatar_url, images } : null;
}

const accountData = (client: MatrixClient, type: string) => client.getAccountData(type as never)?.getContent() as Record<string, any> | undefined;

/** Personal pack first, then packs enabled everywhere, then packs from the current chat. */
export function availablePacks(client: MatrixClient, room: Room | null): Pack[] {
  const packs: Pack[] = [];
  const seen = new Set<string>();
  const add = (p: Pack | null) => {
    if (p && !seen.has(p.id)) {
      seen.add(p.id);
      packs.push(p);
    }
  };
  add(parsePack("personal", (accountData(client, USER_PACK) ?? {}) as RawPack, "My stickers"));
  const enabled = (accountData(client, PACK_ROOMS)?.rooms ?? {}) as Record<string, Record<string, unknown>>;
  for (const [roomId, keys] of Object.entries(enabled)) {
    const r = client.getRoom(roomId);
    for (const key of Object.keys(keys)) {
      const ev = r?.currentState.getStateEvents(ROOM_PACK, key);
      if (r && ev) add(parsePack(`${roomId}|${key}`, ev.getContent(), r.name));
    }
  }
  for (const ev of room?.currentState.getStateEvents(ROOM_PACK) ?? []) {
    add(parsePack(`${room!.roomId}|${ev.getStateKey()}`, ev.getContent(), room!.name));
  }
  return packs;
}

export async function addToPersonalPack(img: { mxc: string; body: string; info?: Record<string, unknown> }, usage: "sticker" | "emoticon" = "sticker"): Promise<void> {
  const client = getClient();
  const current = (accountData(client, USER_PACK) ?? {}) as RawPack;
  const images = { ...current.images };
  if (Object.values(images).some((i) => i.url === img.mxc)) return;
  const base = img.body.toLowerCase().replace(/\.\w+$/, "").replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") || "sticker";
  let code = base;
  for (let i = 2; code in images; i++) code = `${base}_${i}`;
  images[code] = { url: img.mxc, body: img.body, info: img.info, usage: [usage] };
  await client.setAccountData(USER_PACK as never, { pack: { display_name: "My stickers", ...current.pack }, images } as never);
}
export async function removeFromPersonalPack(shortcode: string): Promise<void> {
  const client = getClient();
  const current = (accountData(client, USER_PACK) ?? {}) as RawPack;
  const { [shortcode]: _gone, ...images } = current.images ?? {};
  await client.setAccountData(USER_PACK as never, { ...current, images } as never);
}
export async function togglePackEverywhere(packId: string, on: boolean): Promise<void> {
  const client = getClient();
  const [roomId = "", key = ""] = packId.split("|");
  const rooms = structuredClone((accountData(client, PACK_ROOMS)?.rooms ?? {}) as Record<string, Record<string, object>>);
  if (on) rooms[roomId] = { ...rooms[roomId], [key]: {} };
  else if (rooms[roomId]) delete rooms[roomId][key];
  await client.setAccountData(PACK_ROOMS as never, { rooms } as never);
}
export function isPackEverywhere(client: MatrixClient, packId: string): boolean {
  const [roomId = "", key = ""] = packId.split("|");
  return !!accountData(client, PACK_ROOMS)?.rooms?.[roomId]?.[key];
}

/** Turns any picture into a 512px sticker and adds it to the personal pack. */
export async function createSticker(file: File, usage: "sticker" | "emoticon"): Promise<void> {
  const bmp = await createImageBitmap(file);
  const max = usage === "sticker" ? 512 : 128;
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * k);
  canvas.height = Math.round(bmp.height * k);
  canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
  if (!blob) throw new Error(tr`Could not process the image`);
  const { content_uri } = await getClient().uploadContent(blob, { name: file.name, type: blob.type });
  await addToPersonalPack({ mxc: content_uri, body: file.name.replace(/\.\w+$/, ""), info: { w: canvas.width, h: canvas.height, mimetype: blob.type, size: blob.size } }, usage);
}

/* ---------- saved GIFs ---------- */

export type SavedGif = Record<string, any>;
/** The keys of an encrypted file mustn't reach the server, and it can read account data. So these stay on this device. */
const localGifs = (userId: string): SavedGif[] => {
  try {
    return JSON.parse(localStorage.getItem(savedGifsKey(userId)) ?? "[]") as SavedGif[];
  } catch {
    return [];
  }
};
const setLocalGifs = (userId: string, gifs: SavedGif[]) => localStorage.setItem(savedGifsKey(userId), JSON.stringify(gifs.slice(0, 100)));
const sharedGifs = (client: MatrixClient) => (accountData(client, KEYS.savedGifs)?.gifs as SavedGif[] | undefined) ?? [];
export const savedGifs = (client: MatrixClient): SavedGif[] => [...localGifs(client.getSafeUserId()), ...sharedGifs(client).filter((g) => !g.file)];

export async function toggleSavedGif(content: SavedGif): Promise<boolean> {
  const client = getClient();
  const key = (c: SavedGif) => (c.file?.url ?? c.url) as string;
  const { "m.relates_to": _r, "m.mentions": _m, ...clean } = content;
  const list = clean.file ? localGifs(client.getSafeUserId()) : sharedGifs(client);
  const exists = list.some((g) => key(g) === key(clean));
  const gifs = exists ? list.filter((g) => key(g) !== key(clean)) : [clean, ...list].slice(0, 100);
  if (clean.file) setLocalGifs(client.getSafeUserId(), gifs);
  else await client.setAccountData(KEYS.savedGifs as never, { gifs } as never);
  return !exists;
}

/** Earlier versions gave the server encrypted GIFs together with their keys. */
export async function moveSavedGifs(client: MatrixClient): Promise<void> {
  const shared = sharedGifs(client);
  const secret = shared.filter((g) => g.file);
  if (!secret.length) return;
  const have = localGifs(client.getSafeUserId());
  setLocalGifs(client.getSafeUserId(), [...have, ...secret.filter((g) => !have.some((h) => h.file?.url === g.file.url))]);
  await client.setAccountData(KEYS.savedGifs as never, { gifs: shared.filter((g) => !g.file) } as never);
}
