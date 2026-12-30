import { create } from "zustand";
import { persist } from "zustand/middleware";

export type ThemeMode = "system" | "light" | "dark";
export type DarkStyle = "night" | "midnight";
export type Wallpaper = "dawn" | "meadow" | "sky" | "peach" | "lilac" | "graphite" | "plain" | "custom";

export type OptionalTab = "contacts" | "calls" | "threads";

export interface Settings {
  theme: ThemeMode;
  darkStyle: DarkStyle;
  accent: string;
  wallpaper: Wallpaper;
  /** For the "custom" one. */
  wallpaperColor: string;
  wallpaperPattern: boolean;
  /** Message text size in px. */
  textSize: number;
  /** On an iPhone: as large as the text in other apps, and the interface along with it. */
  systemTextSize: boolean;
  /** Tabs the person took off the bar. Chats and Settings always stay. */
  hiddenTabs: OptionalTab[];
  /** Chats whose threads are folded away in the inbox. */
  foldedInbox: string[];
  bubbleRadius: number;
  reduceMotion: boolean;
  time24h: boolean | null;
  sendWithEnter: boolean;
  bigEmoji: boolean;
  /** Pulling up past the newest message opens the next unread chat. */
  pullForNext: boolean;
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
  /** Send several photos as one message. */
  albums: boolean;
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
  wallpaperColor: "#cfdbe6",
  wallpaperPattern: true,
  hiddenTabs: [],
  foldedInbox: [],
  textSize: 16,
  systemTextSize: true,
  bubbleRadius: 16,
  reduceMotion: false,
  time24h: null,
  sendWithEnter: true,
  bigEmoji: true,
  pullForNext: false,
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
  albums: true,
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
  version: 3,
  // Every setting is stored, also the ones nobody touched. Whoever still has the first colours gets the new ones.
  migrate: (stored, version) => {
    const s = { ...DEFAULTS, ...(stored as Partial<Settings>) };
    // Whoever has chosen a size keeps it.
    if (version < 3) s.systemTextSize = s.textSize === DEFAULTS.textSize;
    return version >= 2 ? s : { ...s, accent: s.accent === "#3390ec" ? DEFAULTS.accent : s.accent, wallpaper: s.wallpaper === "meadow" ? DEFAULTS.wallpaper : s.wallpaper };
  },
}));
export const setSettings = (patch: Partial<Settings>) => useSettings.setState(patch);
export const getSettings = () => useSettings.getState();

export function rememberEmoji(emoji: string): void {
  setSettings({ recentEmoji: [emoji, ...getSettings().recentEmoji.filter((e) => e !== emoji)].slice(0, 32) });
}
