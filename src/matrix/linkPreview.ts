/** What the homeserver found on a page someone linked to. It looks there itself, so the page never sees who reads. */
import type { MatrixClient, MatrixEvent, Room } from "matrix-js-sdk";
import { getSettings } from "@/settings";
import { firstUrl } from "./format";

export type LinkFacts = Record<string, any>;
const cache = new Map<string, Promise<LinkFacts | null>>();
/** In an encrypted chat the server doesn't know the link, and asking tells it. */
export const mayPreview = (room: Room, s = getSettings()) => s.linkPreviews && (!room.hasEncryptionStateEvent() || s.linkPreviewsEncrypted);
export function linkFacts(client: MatrixClient, url: string, ts: number): Promise<LinkFacts | null> {
  let facts = cache.get(url);
  if (!facts) cache.set(url, (facts = client.getUrlPreview(url, ts).then((r) => r as LinkFacts, () => null)));
  return facts;
}
/** The title of the page a message links to. A slow page isn't worth waiting for. */
export async function linkTitle(room: Room, ev: MatrixEvent): Promise<string | null> {
  const url = firstUrl(ev.getContent());
  if (!url || !mayPreview(room)) return null;
  const late = new Promise<null>((done) => setTimeout(() => done(null), 3000));
  const title: unknown = (await Promise.race([linkFacts(room.client, url, ev.getTs()), late]))?.["og:title"];
  return typeof title === "string" && title.trim() ? title.trim() : null;
}
