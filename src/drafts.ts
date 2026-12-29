import type { IContent } from "matrix-js-sdk";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { listAccounts } from "./matrix/session";
import { isWritten, sealedStorage } from "./sealed";

/** Text that isn't sent yet, per account and chat. Encrypted on the device, see sealed.ts. */
interface DraftsState {
  drafts: Record<string, string>;
}
export const useDrafts = create<DraftsState>()(persist(() => ({ drafts: {} }), {
  name: "kite.drafts",
  version: 1,
  storage: sealedStorage<DraftsState>(),
  skipHydration: true,
  // They used to have only the chat's name, so whoever is signed in gets them.
  migrate: (stored) => {
    const user = localStorage.getItem("kite.active");
    const old = (stored as DraftsState | undefined)?.drafts ?? {};
    return { drafts: user ? Object.fromEntries(Object.entries(old).map(([k, v]) => [`${user} ${k}`, v])) : {} };
  },
}));
export const draftKeyOf = (userId: string, roomId: string, threadId?: string | null) => `${userId} ${roomId}${threadId ? `|${threadId}` : ""}`;
export function setDraft(key: string, text: string): void {
  const drafts = { ...useDrafts.getState().drafts };
  if (text.trim()) drafts[key] = text;
  else delete drafts[key];
  useDrafts.setState({ drafts });
}

/** The words of scheduled messages. For encrypted chats the server only gives back what it can't read either. */
interface ScheduledState {
  texts: Record<string, { content: IContent; at: number }>;
}
export const useScheduled = create<ScheduledState>()(persist(() => ({ texts: {} }), {
  name: "kite.scheduledTexts",
  storage: sealedStorage<ScheduledState>(),
  skipHydration: true,
}));
const scheduledKey = (userId: string, delayId: string) => `${userId} ${delayId}`;
export const scheduledText = (userId: string, delayId: string): IContent | undefined => useScheduled.getState().texts[scheduledKey(userId, delayId)]?.content;
export function rememberScheduled(userId: string, delayId: string, content: IContent, at: number): void {
  // Sent a day ago, so nobody asks for them any more.
  const texts = Object.fromEntries(Object.entries(useScheduled.getState().texts).filter(([, t]) => t.at > Date.now() - 86_400_000));
  useScheduled.setState({ texts: { ...texts, [scheduledKey(userId, delayId)]: { content, at } } });
}

/** Reads them from the device. Nothing may be written before that. */
export async function openDrafts(): Promise<void> {
  await Promise.all([useDrafts.persist.rehydrate(), useScheduled.persist.rehydrate()]);
  // Until 0.2.3 they were stored in plain words, and without the account.
  const old = localStorage.getItem("kite.scheduled");
  const user = localStorage.getItem("kite.active");
  if (old && user) {
    for (const [id, content] of Object.entries(JSON.parse(old) as Record<string, IContent>)) rememberScheduled(user, id, content, Date.now());
    // Not before the encrypted copy is there.
    if (await isWritten("kite.scheduledTexts")) localStorage.removeItem("kite.scheduled");
  }
  if (localStorage.getItem("kite.drafts")?.startsWith("{")) useDrafts.setState({});
  // An account can go while its drafts can't be read.
  const here = new Set(listAccounts().map((a) => a.userId));
  if (here.size) for (const k of [...Object.keys(useDrafts.getState().drafts), ...Object.keys(useScheduled.getState().texts)]) {
    const whose = k.slice(0, k.indexOf(" "));
    if (!here.has(whose)) forgetDrafts(whose);
  }
}
/** What one account wrote. */
export function forgetDrafts(userId: string): void {
  const others = <T>(all: Record<string, T>) => Object.fromEntries(Object.entries(all).filter(([k]) => !k.startsWith(`${userId} `)));
  useDrafts.setState((s) => ({ drafts: others(s.drafts) }));
  useScheduled.setState((s) => ({ texts: others(s.texts) }));
}
