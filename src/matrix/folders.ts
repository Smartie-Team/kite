import type { MatrixClient } from "matrix-js-sdk";
import { KEYS } from "@/config";
import { getClient } from "./client";
import { spaceChildren, type Chat } from "./rooms";

export interface Folder {
  id: string;
  title: string;
  emoji?: string;
  types: ("contacts" | "groups" | "channels")[];
  excludeMuted: boolean;
  excludeRead: boolean;
  include: string[];
  exclude: string[];
}

export function listFolders(client: MatrixClient): Folder[] {
  const raw = client.getAccountData(KEYS.folders as never)?.getContent().folders as unknown;
  return Array.isArray(raw) ? (raw as Folder[]) : [];
}
export async function saveFolders(folders: Folder[]): Promise<void> {
  await write({ folders });
}
const write = (change: { folders?: Folder[]; order?: string[] }) => {
  const client = getClient();
  return client.setAccountData(KEYS.folders as never, { ...(client.getAccountData(KEYS.folders as never)?.getContent() as object | undefined), ...change } as never);
};

/** What the tabs above the chats are called in the saved order: a folder by its id, a space by this. */
export const spaceTab = (roomId: string) => `space:${roomId}`;
export function tabOrder(client: MatrixClient): string[] {
  const raw = client.getAccountData(KEYS.folders as never)?.getContent().order as unknown;
  return Array.isArray(raw) ? raw.filter((id) => typeof id === "string") : [];
}
export const saveTabOrder = (order: string[]) => write({ order });
/** In the saved order. What isn't in it yet, such as a space joined since, comes last. */
export function arrange<T extends { id: string }>(items: T[], order: string[]): T[] {
  const place = new Map(order.map((id, i) => [id, i]));
  return items.map((item, i) => ({ item, at: place.get(item.id) ?? order.length + i })).sort((a, b) => a.at - b.at).map((x) => x.item);
}
export const newFolder = (): Folder => ({ id: crypto.randomUUID(), title: "", types: [], excludeMuted: false, excludeRead: false, include: [], exclude: [] });

export function inFolder(f: Folder, c: Chat): boolean {
  if (f.include.includes(c.roomId)) return true;
  if (f.exclude.includes(c.roomId) || c.archived) return false;
  const kind = c.kind === "dm" ? "contacts" : c.kind === "group" ? "groups" : c.kind === "channel" ? "channels" : null;
  if (!kind || !f.types.includes(kind)) return false;
  if (f.excludeMuted && c.muted) return false;
  return !(f.excludeRead && !c.unread && !c.markedUnread);
}

/** Every chat inside a space, including nested spaces. */
export function spaceMembers(client: MatrixClient, spaceId: string, seen = new Set<string>()): Set<string> {
  const out = new Set<string>();
  if (seen.has(spaceId)) return out;
  seen.add(spaceId);
  const space = client.getRoom(spaceId);
  if (!space) return out;
  for (const id of spaceChildren(space)) {
    if (client.getRoom(id)?.isSpaceRoom()) spaceMembers(client, id, seen).forEach((x) => out.add(x));
    else out.add(id);
  }
  return out;
}
