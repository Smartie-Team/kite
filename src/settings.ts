import { create } from "zustand";
import { persist } from "zustand/middleware";

export type ThemeMode = "system" | "light" | "dark";
export type DarkStyle = "night" | "midnight";
export type Wallpaper = "dawn" | "meadow" | "sky" | "peach" | "lilac" | "graphite" | "plain";

export type OptionalTab = "contacts" | "calls" | "threads";

export interface Settings {
  theme: ThemeMode;
  darkStyle: DarkStyle;
  accent: string;
  wallpaper: Wallpaper;
  wallpaperPattern: boolean;
  /** Message text size in px. */
  textSize: number;
  /** Tabs the person took off the bar. Chats and Settings always stay. */
  hiddenTabs: OptionalTab[];
  /** Chats whose threads are folded away in the inbox. */
  foldedInbox: string[];
  bubbleRadius: number;
  reduceMotion: boolean;
  time24h: boolean | null;
  sendWithEnter: boolean;
  bigEmoji: boolean;
  quickReaction: string;

  notifyEnabled: boolean;
  notifyPreview: boolean;
  notifySound: boolean;
  badgeIncludeMuted: boolean;

  sendReadReceipts: boolean;
  sendTyping: boolean;
  sharePresence: boolean;
  linkPreviews: boolean;
  /** The homeserver fetches previews, so it would learn links sent in encrypted chats. */
  linkPreviewsEncrypted: boolean;
  loadMaps: boolean;

  autoDownloadPhotos: boolean;
  autoDownloadVideos: boolean;
  autoplayGifs: boolean;
  cacheLimitMb: number;

  /** Write out voice messages while recording them. */
  liveText: boolean;
  /** What sending a recording sends: the voice with its words, or only one of them. */
  voiceSend: "both" | "voice" | "text";
  /** The language to write speech in. Null listens for it. */
  speechLang: string | null;
  /** The last language heard in the person's own recordings. */
  lastSpeechLang: string | null;

  recentEmoji: string[];
  notificationsAsked: boolean;
}

export const DEFAULTS: Settings = {
  theme: "system",
  darkStyle: "night",
  accent: "#3a78e8",
  wallpaper: "dawn",
  wallpaperPattern: true,
  hiddenTabs: [],
  foldedInbox: [],
  textSize: 16,
  bubbleRadius: 16,
  reduceMotion: false,
  time24h: null,
  sendWithEnter: true,
  bigEmoji: true,
  quickReaction: "❤️",
  notifyEnabled: true,
  notifyPreview: true,
  notifySound: true,
  badgeIncludeMuted: false,
  sendReadReceipts: true,
  sendTyping: true,
  sharePresence: true,
  linkPreviews: true,
  linkPreviewsEncrypted: false,
  loadMaps: true,
  autoDownloadPhotos: true,
  autoDownloadVideos: false,
  autoplayGifs: true,
  cacheLimitMb: 1024,
  liveText: true,
  voiceSend: "both",
  speechLang: null,
  lastSpeechLang: null,
  recentEmoji: ["👍", "❤️", "😂", "🔥", "🎉", "😢", "🙏", "👏"],
  notificationsAsked: false,
};

export const useSettings = create<Settings>()(persist(() => DEFAULTS, {
  name: "kite.settings",
  version: 2,
  // Every setting is stored, also the ones nobody touched. Whoever still has the first colours gets the new ones.
  migrate: (stored, version) => {
    const s = { ...DEFAULTS, ...(stored as Partial<Settings>) };
    return version >= 2 ? s : { ...s, accent: s.accent === "#3390ec" ? DEFAULTS.accent : s.accent, wallpaper: s.wallpaper === "meadow" ? DEFAULTS.wallpaper : s.wallpaper };
  },
}));
export const setSettings = (patch: Partial<Settings>) => useSettings.setState(patch);
export const getSettings = () => useSettings.getState();

export function rememberEmoji(emoji: string): void {
  setSettings({ recentEmoji: [emoji, ...getSettings().recentEmoji.filter((e) => e !== emoji)].slice(0, 32) });
}

/** Drafts per account and chat. Kept on this device only. */
interface DraftsState {
  drafts: Record<string, string>;
}
export const useDrafts = create<DraftsState>()(persist(() => ({ drafts: {} }), {
  name: "kite.drafts",
  version: 1,
  // They used to have only the chat's name, so whoever is signed in gets them.
  migrate: (stored) => {
    const user = localStorage.getItem("kite.active");
    const old = (stored as DraftsState | undefined)?.drafts ?? {};
    return { drafts: user ? Object.fromEntries(Object.entries(old).map(([k, v]) => [`${user} ${k}`, v])) : {} };
  },
}));
export const draftKeyOf = (userId: string, roomId: string, threadId?: string | null) => `${userId} ${roomId}${threadId ? `|${threadId}` : ""}`;
export function forgetDrafts(userId: string): void {
  useDrafts.setState((s) => ({ drafts: Object.fromEntries(Object.entries(s.drafts).filter(([k]) => !k.startsWith(`${userId} `))) }));
}
export function setDraft(key: string, text: string): void {
  const drafts = { ...useDrafts.getState().drafts };
  if (text.trim()) drafts[key] = text;
  else delete drafts[key];
  useDrafts.setState({ drafts });
}

/** App lock. Only a salted hash of the passcode is stored. */
interface LockState {
  hash: string | null;
  salt: string;
  biometrics: boolean;
  autoLockMinutes: number;
}
export const useLock = create<LockState>()(
  persist(() => ({ hash: null, salt: "", biometrics: false, autoLockMinutes: 5 }) as LockState, { name: "kite.lock" }),
);
/** Whether the lock screen is up right now. */
export const useLocked = create<{ locked: boolean }>(() => ({ locked: !!useLock.getState().hash }));

export async function hashPasscode(code: string, salt: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(code), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(salt), iterations: 310_000 },
    key,
    256,
  );
  return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
