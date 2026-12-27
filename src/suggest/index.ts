/** Suggested names for threads, from a small model on this device. What people wrote never leaves it. */
import type { MatrixEvent, Room } from "matrix-js-sdk";
import { create } from "zustand";
import { plainBody } from "@/matrix/events";
import { deviceModel, systemLanguages, type DeviceModelState } from "@/platform";
import { linkTitle, mayPreview } from "@/matrix/linkPreview";
import { firstUrl } from "@/matrix/format";
import { NAME_TOKENS, nameRequest, namesFrom, withTitle } from "./prompts";

export const canSuggest = !!deviceModel;
export const useModel = create<{ state: DeviceModelState | null }>(() => ({ state: null }));

let watching: ReturnType<typeof setTimeout> | undefined;
/** Asks how things are, and keeps asking while a download runs. */
export async function checkModel(): Promise<DeviceModelState | null> {
  if (!deviceModel) return null;
  clearTimeout(watching);
  const state = await deviceModel.state();
  useModel.setState({ state });
  clearTimeout(watching);
  if (state.status === "downloading") watching = setTimeout(() => void checkModel().catch(() => undefined), 500);
  return state;
}
export async function downloadModel(): Promise<void> {
  await deviceModel!.download();
  const now = await checkModel();
  if (now?.error) throw new Error(now.error);
}
export const cancelModel = async () => (await deviceModel!.cancel(), void (await checkModel()));
export const removeModel = async () => (await deviceModel!.remove(), void (await checkModel()));

/** The first words of a thread, oldest first. Pictures and files without a caption say nothing here. */
function wordsOf(room: Room, root: MatrixEvent): string[] {
  const replies = room.getThread(root.getId()!)?.events ?? [];
  return [root, ...replies.filter((e) => e.getId() !== root.getId() && !e.isRelation("m.replace") && !e.isRelation("m.annotation"))]
    .slice(0, 12)
    .filter((e) => !e.isRedacted() && !e.isDecryptionFailure() && ["m.text", "m.notice", "m.emote"].includes(e.getContent().msgtype as string))
    .map((e) => plainBody(e.getContent()));
}
export interface About {
  words: string[];
  /** The title of the page the first message links to. */
  title?: () => Promise<string | null>;
}
/** What a thread can be named after. Null when there's nothing to go by, or no model. */
export function aboutOf(room: Room, root: MatrixEvent): About | null {
  const words = wordsOf(room, root);
  const linked = !!firstUrl(root.getContent()) && mayPreview(room);
  if (!canSuggest || (!linked && !nameRequest(words, []))) return null;
  return { words, ...(linked ? { title: () => linkTitle(room, root) } : {}) };
}
/** Up to three names. Empty when nothing good came of it. */
export async function suggestNames(about: About, current: string): Promise<string[]> {
  const messages = withTitle(about.words, (await about.title?.()) ?? null);
  const request = nameRequest(messages, await systemLanguages().catch(() => navigator.languages));
  return request ? namesFrom(await deviceModel!.run(request.prompt, request.grammar, NAME_TOKENS), messages, current) : [];
}
