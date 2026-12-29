import { ClientEvent, SyncState, type MatrixClient, type MatrixEvent } from "matrix-js-sdk";
import { KEYS } from "@/config";
import { DEFAULTS, getSettings, setSettings, useSettings, type OptionalTab, type Settings } from "@/settings";

/**
 * Settings that follow a person to all their devices, in the account's own data on the server. The rest stays where it was
 * set, because it depends on the screen, the battery or the place: theme, text size, motion, notifications and downloads.
 *
 * Each check says whether a value from the server is one that Kite itself could have written.
 */
const flag = (v: unknown) => typeof v === "boolean";
const colour = (v: unknown) => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);
const oneOf = (...all: unknown[]) => (v: unknown) => all.includes(v);
const TABS: OptionalTab[] = ["contacts", "calls", "threads"];
const SHARED: Partial<Record<keyof Settings, (v: unknown) => boolean>> = {
  quickReaction: (v) => typeof v === "string" && !!v.trim() && v.length <= 32,
  accent: colour,
  darkStyle: oneOf("night", "midnight"),
  wallpaper: oneOf("dawn", "meadow", "sky", "peach", "lilac", "graphite", "plain", "custom"),
  wallpaperColor: colour,
  wallpaperPattern: flag,
  bubbleRadius: (v) => typeof v === "number" && v >= 4 && v <= 20,
  hiddenTabs: (v) => Array.isArray(v) && v.every((t) => TABS.includes(t as OptionalTab)),
  time24h: oneOf(null, true, false),
  bigEmoji: flag,
  pullForNext: flag,
  sendReadReceipts: flag,
  sendTyping: flag,
  sharePresence: flag,
  linkPreviews: flag,
  linkPreviewsEncrypted: flag,
  loadMaps: flag,
  albums: flag,
  voiceSend: oneOf("both", "voice", "text"),
};
type Key = keyof Settings;
type Values = Record<string, unknown>;
const NAMES = Object.keys(SHARED) as Key[];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** What the server has, without anything Kite couldn't have written. */
export const readShared = (content: Values): Partial<Settings> =>
  Object.fromEntries(NAMES.filter((k) => k in content && SHARED[k]!(content[k])).map((k) => [k, content[k]]));
/** The first time, a device brings along what someone changed on it. What another device already set wins. */
export const firstTime = (own: Settings, server: Values): Key[] => NAMES.filter((k) => !(k in server) && !same(own[k], DEFAULTS[k]));
/** What to take over. A change that's still on its way to the server is newer than what the server has. */
export const toAdopt = (own: Settings, server: Values, waiting: Key[]): Partial<Settings> =>
  Object.fromEntries(Object.entries(readShared(server)).filter(([k, v]) => !waiting.includes(k as Key) && !same(own[k as Key], v)));

/** Changes the server doesn't have yet, for each account. They survive a restart without a network. */
const STORED = "kite.settingsSync";
type Waiting = Record<string, Key[]>;
function load(): Waiting {
  try {
    return (JSON.parse(localStorage.getItem(STORED) ?? "{}") ?? {}) as Waiting;
  } catch {
    return {};
  }
}
const store = (userId: string, keys: Key[]) => localStorage.setItem(STORED, JSON.stringify({ ...load(), [userId]: keys }));
export function forgetSettingsSync(userId: string): void {
  const { [userId]: _gone, ...rest } = load();
  localStorage.setItem(STORED, JSON.stringify(rest));
}

/** Choosing a colour changes the setting many times a second. */
const SETTLE_MS = 600;
const AGAIN_MS = 30_000;

export function syncSettings(client: MatrixClient): () => void {
  const me = client.getSafeUserId();
  const type = KEYS.settings as never;
  const known = load()[me];
  let waiting: Key[] = known ?? [];
  let first = !known;
  /** What's stored on the device can be older than the settings, so nothing counts before the server has answered. */
  let live = false;
  let adopting = false;
  let sending = false;
  let stopped = false;
  let failedAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const server = () => (client.getAccountData(type)?.getContent() ?? {}) as Values;

  const send = async () => {
    if (!live || sending || !waiting.length || Date.now() - failedAt < AGAIN_MS) return;
    sending = true;
    const own = getSettings();
    const sent = Object.fromEntries(waiting.map((k) => [k, own[k]]));
    try {
      await client.setAccountData(type, { ...server(), ...sent } as never);
      if (stopped) return;
      waiting = waiting.filter((k) => !(k in sent) || !same(sent[k], getSettings()[k]));
      store(me, waiting);
    } catch (e) {
      failedAt = Date.now();
      console.warn("Could not save settings to the account", e);
    } finally {
      sending = false;
    }
    if (waiting.length) later();
  };
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(() => ((timer = undefined), void send()), SETTLE_MS);
  };
  const adopt = () => {
    const news = toAdopt(getSettings(), server(), waiting);
    if (!Object.keys(news).length) return;
    adopting = true;
    try {
      setSettings(news);
    } finally {
      adopting = false;
    }
  };

  const offSettings = useSettings.subscribe((now, before) => {
    if (adopting) return;
    const changed = NAMES.filter((k) => !same(now[k], before[k]));
    if (!changed.length) return;
    waiting = [...new Set([...waiting, ...changed])];
    // Before the first answer the device's older changes aren't known yet, and storing would say that they are.
    if (!first) store(me, waiting);
    failedAt = 0;
    later();
  });
  const onData = (ev: MatrixEvent) => void (live && ev.getType() === KEYS.settings && adopt());
  const onSync = (state: SyncState, _old: SyncState | null, data?: { fromCache?: boolean }) => {
    if ((state !== SyncState.Syncing && state !== SyncState.Prepared) || data?.fromCache) return;
    if (!live) {
      live = true;
      if (first) waiting = [...new Set([...waiting, ...firstTime(getSettings(), server())])];
      first = false;
      store(me, waiting);
      adopt();
    }
    if (waiting.length && !sending && !timer) later();
  };
  client.on(ClientEvent.AccountData, onData);
  client.on(ClientEvent.Sync, onSync);
  const now = client.getSyncState();
  if (now) onSync(now, null, client.getSyncStateData() ?? undefined);
  return () => {
    stopped = true;
    clearTimeout(timer);
    offSettings();
    client.off(ClientEvent.AccountData, onData);
    client.off(ClientEvent.Sync, onSync);
  };
}
