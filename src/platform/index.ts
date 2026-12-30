/**
 * The only module that knows which shell we are running in.
 * Every native capability has a browser fallback, so features never branch on platform themselves.
 */
import { language, tr } from "@/i18n";
import { MENU } from "@/uk";
import { pullKeyboard, setKeyboard, slideKeyboard } from "./keyboard";
import { Capacitor, registerPlugin } from "@capacitor/core";
import { APP_NAME, URL_SCHEME } from "@/config";

export type Platform = "ios" | "mac" | "web";
const isTauri = "__TAURI_INTERNALS__" in window;
export const platform: Platform = Capacitor.getPlatform() === "ios" ? "ios" : isTauri ? "mac" : "web";
export const isNative = platform !== "web";
export const isApple = /Mac|iPhone|iPad/.test(navigator.userAgent);
export const isTouch = matchMedia("(pointer: coarse)").matches;
export const modKey = isApple ? "⌘" : "Ctrl+";

/** Local Swift plugin: keychain, biometrics, location. See ios/App/App/KitePlugin.swift. */
interface KiteNative {
  secureGet(o: { key: string }): Promise<{ value: string | null }>;
  secureSet(o: { key: string; value: string }): Promise<void>;
  secureRemoveAll(o: { prefix: string }): Promise<void>;
  secureRemove(o: { key: string }): Promise<void>;
  biometryAvailable(): Promise<{ type: "face" | "touch" | "none" }>;
  authenticate(o: { reason: string }): Promise<{ ok: boolean }>;
  haptic(o: { kind: HapticKind }): Promise<void>;
  /** Plays `public/sounds/<name>.wav`. */
  sound(o: { name: string }): Promise<void>;
  /** Keeps a picture of the screen in front until `ready`. */
  freeze(): Promise<void>;
  languages(): Promise<{ languages: string[] }>;
  confirm(o: { title: string; text?: string; confirm: string; danger?: boolean }): Promise<{ ok: boolean }>;
  prompt(o: { title: string; text?: string; label: string; initial?: string; confirm: string; secure?: boolean; allowEmpty?: boolean }): Promise<{ value?: string }>;
  ready(): Promise<void>;
  clock(): Promise<{ ms: number }>;
  forgetFiles(): Promise<void>;
  /** Whether the screen shows more pictures a second than WebKit lets the page draw. */
  display(): Promise<{ between: boolean }>;
  clearNotifications(o: { roomIds: string[]; all?: boolean }): Promise<void>;
  pickFiles(o: { source: FileSource; multiple: boolean; video: boolean }): Promise<{ files: { path: string; name: string; type: string }[] }>;
  appearance(o: { mode: "system" | "light" | "dark"; darkBackground: string }): Promise<void>;
  fieldHeight(o: { height: number }): Promise<void>;
  webAuth(o: { url: string; scheme: string }): Promise<{ url: string }>;
  callsForget(): Promise<void>;
  /** What was done on notifications and isn't carried out yet. */
  answers(): Promise<{ answers: Answer[] }>;
  answered(o: { id: string }): Promise<void>;
  /** What another app has shared to Kite, once. */
  takeShared(): Promise<{ files?: { path: string; name: string; type: string }[]; text?: string }>;
  callStart(o: { id: string; name: string; video: boolean }): Promise<{ shown: boolean }>;
  callEnd(o: { id: string; reason: RingEnd }): Promise<void>;
  addListener(event: "filesChosen", cb: () => void): Promise<{ remove(): Promise<void> }>;
  addListener(event: "callAction", cb: (a: SystemCallAction) => void): Promise<{ remove(): Promise<void> }>;
  watchLocation(o: object, cb: (p: Position | null, error?: { code?: string }) => void): Promise<string>;
  clearLocation(o: { id?: string }): Promise<void>;
  modelState(): Promise<DeviceModelState>;
  modelDownload(): Promise<void>;
  modelCancel(): Promise<void>;
  modelRemove(): Promise<void>;
  modelRun(o: { prompts: string[]; grammar: string; maxTokens: number }): Promise<{ texts: string[] }>;
}
export interface DeviceModelState {
  status: "absent" | "downloading" | "ready";
  /** 0 to 1. */
  progress: number;
  bytes: number;
  /** Why the last download failed. */
  error?: string | null;
}
export const KiteNative = registerPlugin<KiteNative>("Kite");

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

/** Keychain on iPhone and Mac, localStorage in browsers (which have nothing better). */
export const secureStore = {
  async get(key: string): Promise<string | null> {
    if (platform === "ios") return (await KiteNative.secureGet({ key })).value ?? null;
    if (platform === "mac") return tauriInvoke<string | null>("secure_get", { key });
    return localStorage.getItem(key);
  },
  async set(key: string, value: string): Promise<void> {
    if (platform === "ios") return KiteNative.secureSet({ key, value });
    if (platform === "mac") return tauriInvoke("secure_set", { key, value });
    localStorage.setItem(key, value);
  },
  async remove(key: string): Promise<void> {
    if (platform === "ios") return KiteNative.secureRemove({ key });
    if (platform === "mac") return tauriInvoke("secure_remove", { key });
    localStorage.removeItem(key);
  },
  /** Everything whose name starts like this. Only the iPhone app keeps such lists. */
  async removeAll(prefix: string): Promise<void> {
    if (platform === "ios") await KiteNative.secureRemoveAll({ prefix });
  },
};

/** Everything Kite has in the Keychain, whichever account it was for. The Mac can only remove what it knows by name. */
export const forgetSecrets = () => secureStore.removeAll("kite.");
/** Copies of files that were picked, sent or shared, and what WebKit keeps of pictures. Only the iPhone app makes any. */
export const forgetFiles = async () => void (platform === "ios" && (await KiteNative.forgetFiles()));
/** Milliseconds from a clock that nobody can set. It starts again with the device. Browsers only have the ordinary one. */
export async function clock(): Promise<number> {
  if (platform === "ios") return (await KiteNative.clock()).ms;
  if (platform === "mac") return tauriInvoke<number>("clock");
  return Date.now();
}

export const biometrics = {
  async type(): Promise<"face" | "touch" | "none"> {
    if (platform !== "ios") return "none";
    return (await KiteNative.biometryAvailable().catch(() => ({ type: "none" as const }))).type;
  },
  async authenticate(): Promise<boolean> {
    if (platform !== "ios") return false;
    return (await KiteNative.authenticate({ reason: tr`Unlock ${APP_NAME}` }).catch(() => ({ ok: false }))).ok;
  },
};

type HapticKind = "heavy" | "light" | "medium" | "selection" | "success" | "error";
export function haptic(kind: HapticKind = "light"): void {
  if (platform === "ios") void KiteNative.haptic({ kind });
}

/** The person's languages, with those of their keyboards on an iPhone. */
export async function systemLanguages(): Promise<string[]> {
  if (platform === "ios") return (await KiteNative.languages()).languages;
  if (platform === "mac") return tauriInvoke<string[]>("languages");
  return [...navigator.languages];
}

/** The system's own alert on an iPhone. Null where Kite shows its own. */
export const nativeAlert = platform !== "ios" ? null : {
  confirm: async (o: { title: string; text?: string; confirm: string; danger?: boolean }) => (await KiteNative.confirm(o)).ok,
  prompt: async (o: { title: string; text?: string; label: string; initial?: string; confirm: string; secure?: boolean; allowEmpty?: boolean }) => (await KiteNative.prompt(o)).value ?? null,
};
/**
 * A small language model on the graphics chip of an iPhone or a Mac. Browsers have none, so it's null there. Both apps run
 * the same code, see native/model.
 */
export const deviceModel = platform === "web" ? null : {
  state: () => (platform === "ios" ? KiteNative.modelState() : tauriInvoke<DeviceModelState>("model_state")),
  download: () => (platform === "ios" ? KiteNative.modelDownload() : tauriInvoke<void>("model_download")),
  cancel: () => (platform === "ios" ? KiteNative.modelCancel() : tauriInvoke<void>("model_cancel")),
  remove: () => (platform === "ios" ? KiteNative.modelRemove() : tauriInvoke<void>("model_remove")),
  /** Answers the prompt. The model is in memory only until this is done. */
  run: async (prompt: string, grammar: string, maxTokens: number): Promise<string> => {
    const o = { prompts: [prompt], grammar, maxTokens };
    return (platform === "ios" ? (await KiteNative.modelRun(o)).texts : await tauriInvoke<string[]>("model_run", o))[0] ?? "";
  },
};
/** The app has something to show, so the launch screen can go. */
export const systemSound = (name: string) => void KiteNative.sound({ name });
/** The page is about to go. What still runs breaks off, and nobody has to hear of that. */
export const leaving = () => addEventListener("unhandledrejection", (e) => e.preventDefault());
/** The page is about to start again. On the iPhone nobody has to see that. */
export const beforeRestart = async () => void (platform === "ios" && (await KiteNative.freeze().catch(() => undefined)));
export const appReady = () => void (platform === "ios" && KiteNative.ready());

const SAFE_SCHEMES = ["http:", "https:", "mailto:", "tel:", "geo:", "sms:"];
export async function openExternal(url: string): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return;
  }
  if (!SAFE_SCHEMES.includes(parsed.protocol)) return;
  if (platform === "mac") {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    return openUrl(url);
  }
  if (platform === "ios" && parsed.protocol.startsWith("http")) {
    const { Browser } = await import("@capacitor/browser");
    const closed = await Browser.addListener("browserFinished", () => (void closed.remove(), returned()));
    return Browser.open({ url });
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

const comebacks = new Set<() => void>();
const returned = () => comebacks.forEach((cb) => cb());
/**
 * Runs when someone comes back from another app, window or web page, where they may have changed things. On the iPhone a
 * page opens on top of the app, which stays visible all along, so closing that page counts too.
 */
export function onReturn(cb: () => void): () => void {
  const visible = () => document.visibilityState === "visible" && cb();
  comebacks.add(cb);
  window.addEventListener("focus", cb);
  document.addEventListener("visibilitychange", visible);
  return () => {
    comebacks.delete(cb);
    window.removeEventListener("focus", cb);
    document.removeEventListener("visibilitychange", visible);
  };
}

/** Where the identity provider should send the user back to. */
export function authRedirectUrl(): string {
  return isNative ? `${URL_SCHEME}:/auth` : `${location.origin}${location.pathname}`;
}

/**
 * Runs a browser sign-in. Native shells resolve with the callback URL;
 * the web build navigates away and picks the callback up on the next load.
 */
export async function runWebAuth(url: string): Promise<string | null> {
  if (platform === "ios") return (await KiteNative.webAuth({ url, scheme: URL_SCHEME })).url;
  if (platform === "mac") {
    const { onOpenUrl } = await import("@tauri-apps/plugin-deep-link");
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    return new Promise((resolve, reject) => {
      let stop: (() => void) | undefined;
      const timer = setTimeout(() => {
        stop?.();
        reject(new Error(tr`Sign-in timed out. Please try again.`));
      }, 10 * 60_000);
      void onOpenUrl((urls) => {
        const hit = urls.find((u) => u.startsWith(`${URL_SCHEME}:/auth`));
        if (!hit) return;
        clearTimeout(timer);
        stop?.();
        resolve(hit);
      }).then((un) => {
        stop = un;
        return openUrl(url);
      }, reject);
    });
  }
  location.assign(url);
  return null;
}

/** False when someone closed the sheet without choosing a place. */
export async function saveFile(blob: Blob, name: string): Promise<boolean> {
  const safeName = name.replace(/[/\\:\0]/g, "_").replace(/^\.+/, "") || "file";
  if (platform === "ios") {
    const { Filesystem, Directory } = await import("@capacitor/filesystem");
    const { Share } = await import("@capacitor/share");
    const { uri } = await Filesystem.writeFile({ path: safeName, data: await blobToBase64(blob), directory: Directory.Cache });
    const saved = await Share.share({ files: [uri] }).then(() => true, () => false); // Rejects when the user closes the sheet.
    await Filesystem.deleteFile({ path: safeName, directory: Directory.Cache }).catch(() => undefined);
    return saved;
  }
  if (platform === "mac") {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const path = await save({ defaultPath: safeName });
    if (!path) return false;
    const { writeFile } = await import("@tauri-apps/plugin-fs");
    await writeFile(path, new Uint8Array(await blob.arrayBuffer()));
    return true;
  }
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement("a"), { href: url, download: safeName });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return true;
}

export async function shareText(text: string): Promise<"shared" | "copied"> {
  if (platform === "ios") {
    const { Share } = await import("@capacitor/share");
    await Share.share({ text }).catch(() => undefined);
    return "shared";
  }
  await copyText(text);
  return "copied";
}

export async function copyText(text: string): Promise<void> {
  await navigator.clipboard.writeText(text);
}

/** Clipboards only take PNG. Pass a promise, because Safari wants the copy to start during the click. */
export async function copyImage(image: Promise<Blob>): Promise<void> {
  const png = image.then(async (blob) => {
    const bitmap = await createImageBitmap(blob);
    const canvas = Object.assign(document.createElement("canvas"), { width: bitmap.width, height: bitmap.height });
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
    return new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error(tr`Could not copy the picture`))), "image/png"));
  });
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error ?? new Error(tr`Could not read file`));
    reader.readAsDataURL(blob);
  });
}

export async function setBadge(count: number): Promise<void> {
  try {
    if (platform === "ios") {
      // Setting a badge would bring up the system's permission prompt before the user has asked for notifications.
      if ((await notifications.permission()) !== "granted") return;
      const { Badge } = await import("@capawesome/capacitor-badge");
      await Badge.set({ count });
    } else if (platform === "mac") {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().setBadgeCount(count || undefined);
    } else if ("setAppBadge" in navigator) {
      await (count ? navigator.setAppBadge(count) : navigator.clearAppBadge());
    }
  } catch {
    // Badging needs notification permission; without it there is nothing to show.
  } finally {
    document.title = count ? `(${count}) ${APP_NAME}` : APP_NAME;
  }
}

export type NotificationPermissionState = "granted" | "denied" | "default";
/** What a notification is about. The thread is only there if it was known when the notification was made. */
export interface Notified { roomId: string; eventId?: string; threadId?: string; /** The ringing call it was about. */ callId?: string; /** Leads to the message itself, not to what's unread. */ reminder?: boolean }
/** Reminders are told apart from messages, so reading the chat doesn't take them away. */
export const reminderTag = (eventId: string) => `${eventId}#reminder`;
/** A reply typed into a notification, or its "Mark as read". `account` is the push tag, for notifications that came as a push. */
export interface Answer { id: string; kind: "reply" | "read"; text?: string; /** When it was given. */ at: number; about: Notified; account?: string }
const shownHere = new Map<string, Notification>();
let asking: Promise<NotificationPermissionState> | null = null;
/** iOS wants a number for each notification. The same message always gets the same one. */
/** What an iPhone keeps with a reminder, enough to set it again. */
interface Coming extends Notified { account: string; at: number; sound: boolean }
const asReminder = (r: Coming, { title, body }: { title: string; body: string }) => ({
  // Two accounts can have one about the same message.
  id: numberOf(`${r.account} ${r.eventId}`), title, body, threadIdentifier: reminderTag(r.eventId!), schedule: { at: new Date(r.at) }, ...(r.sound ? { sound: "default" } : {}), extra: r,
});
const remindersComing = async (): Promise<{ id: number; extra: Coming }[]> => {
  const { LocalNotifications } = await import("@capacitor/local-notifications");
  return (await LocalNotifications.getPending()).notifications.flatMap(({ id, extra }) => ((extra as Partial<Coming> | undefined)?.reminder ? [{ id, extra: extra as Coming }] : []));
};
/** One change of the reminders after another, or an earlier one could bring back what a later one took away. */
let reminding: Promise<unknown> = Promise.resolve();
const afterOthers = (f: () => Promise<void>): Promise<void> => {
  const next = reminding.then(f);
  reminding = next.catch(() => undefined);
  return next;
};
const numberOf = (id: string) => [...id].reduce((n, c) => (n * 31 + c.codePointAt(0)!) % 2_147_483_647, 7);
export const notifications = {
  async permission(): Promise<NotificationPermissionState> {
    if (platform === "ios") {
      const { LocalNotifications } = await import("@capacitor/local-notifications");
      const { display } = await LocalNotifications.checkPermissions();
      return display === "granted" ? "granted" : display === "denied" ? "denied" : "default";
    }
    if (platform === "mac") {
      return tauriInvoke<NotificationPermissionState>("notify_permission", { ask: false });
    }
    return "Notification" in window ? Notification.permission : "denied";
  },
  async request(): Promise<NotificationPermissionState> {
    if (platform === "ios") {
      const { LocalNotifications } = await import("@capacitor/local-notifications");
      return (await LocalNotifications.requestPermissions()).display === "granted" ? "granted" : "denied";
    }
    if (platform === "mac") {
      return tauriInvoke<NotificationPermissionState>("notify_permission", { ask: true });
    }
    return "Notification" in window ? Notification.requestPermission() : "denied";
  },
  async show(o: { title: string; body: string; icon?: string; roomId: string; eventId?: string; threadId?: string; sound?: boolean; reminder?: boolean; /** What can be done on it without opening Kite. A reply includes marking as read. */ answer?: Answer["kind"]; onClick: () => void }): Promise<void> {
    const about: Notified = { roomId: o.roomId, eventId: o.eventId, threadId: o.threadId, reminder: o.reminder };
    const group = o.reminder ? reminderTag(o.eventId!) : o.roomId;
    let allowed = await this.permission();
    // Versions before this one never asked on a Mac, so nobody was told that it's needed.
    if (platform === "mac" && allowed === "default") allowed = await (asking ??= this.request().finally(() => (asking = null)));
    if (allowed !== "granted") return;
    if (platform === "ios") {
      const { LocalNotifications } = await import("@capacitor/local-notifications");
      await LocalNotifications.schedule({
        notifications: [
          { id: Date.now() % 2_000_000_000, title: o.title, body: o.body, threadIdentifier: group, ...(o.sound ? { sound: "default" } : {}), ...(o.answer ? { actionTypeId: o.answer } : {}), extra: about },
        ],
      });
      return;
    }
    if (platform === "mac") {
      await tauriInvoke("notify_show", { title: o.title, body: o.body, room: group, about: JSON.stringify(about), answer: o.answer ?? "" });
      return;
    }
    // Installed web apps on phones can only notify through the service worker.
    const worker = await navigator.serviceWorker?.getRegistration();
    if (worker?.active) return worker.showNotification(o.title, { body: o.body, icon: o.icon, tag: group, silent: true, data: about, ...(o.answer ? { actions: [{ action: "read", title: tr`Mark as read` }] } : {}) } as NotificationOptions);
    const n = new Notification(o.title, { body: o.body, icon: o.icon, tag: group, silent: true });
    n.onclick = () => {
      window.focus();
      o.onClick();
      n.close();
    };
    shownHere.set(group, n);
  },
  /** An iPhone keeps reminders itself, and shows them while Kite is closed. */
  remindsAlone: platform === "ios",
  /** Replaces the reminders that are still to come. */
  remindLater: (all: { eventId: string; roomId: string; threadId?: string; at: number; title: string; body: string }[], account: string, sound: boolean): Promise<void> => afterOthers(async () => {
    const { LocalNotifications } = await import("@capacitor/local-notifications");
    const old = (await remindersComing()).filter((n) => n.extra.account === account);
    if (old.length) await LocalNotifications.cancel({ notifications: old.map(({ id }) => ({ id })) });
    if (!all.length || (await notifications.permission()) !== "granted") return;
    await LocalNotifications.schedule({ notifications: all.map((r) => asReminder({ roomId: r.roomId, eventId: r.eventId, threadId: r.threadId, reminder: true, account, at: r.at, sound }, r)) });
  }),
  /** From now on none of them says what it's about, whichever account it belongs to. Without `text` none comes at all. */
  remindQuietly: (text: { title: string; body: string } | null): Promise<void> => afterOthers(async () => {
    if (platform !== "ios") return;
    const { LocalNotifications } = await import("@capacitor/local-notifications");
    const all = await remindersComing();
    if (!all.length) return;
    await LocalNotifications.cancel({ notifications: all.map(({ id }) => ({ id })) });
    if (text) await LocalNotifications.schedule({ notifications: all.map((n) => asReminder(n.extra, text)) });
  }),
  /** An account leaves this device. What it wanted to be reminded of has the words of its messages. */
  forgetReminders: (account: string): Promise<void> => afterOthers(async () => {
    if (platform !== "ios") return;
    const { LocalNotifications } = await import("@capacitor/local-notifications");
    const coming = (await remindersComing()).filter((n) => n.extra.account === account);
    if (coming.length) await LocalNotifications.cancel({ notifications: coming.map(({ id }) => ({ id })) });
    const shown = (await LocalNotifications.getDeliveredNotifications()).notifications.filter((n) => (n.extra as Partial<Coming> | undefined)?.reminder && (n.extra as Coming).account === account);
    if (shown.length) await LocalNotifications.removeDeliveredNotifications({ notifications: shown });
  }),
  /** Takes back everything, and has Apple send nothing more. The homeserver may not know yet that nobody is signed in. */
  async forget(roomIds: string[], pushToo: boolean): Promise<void> {
    // Not by chat: nobody knows all of them right after the start. And not through the push plugin, which refuses until it's registered.
    if (platform === "mac") return tauriInvoke("notify_clear", { rooms: [], all: true });
    if (platform !== "ios") {
      const worker = await navigator.serviceWorker?.getRegistration();
      for (const n of [...shownHere.values(), ...((await worker?.getNotifications?.()) ?? [])]) n.close();
      return shownHere.clear();
    }
    await KiteNative.clearNotifications({ roomIds, all: true });
    if (pushToo) await (await import("@capacitor/push-notifications")).PushNotifications.unregister();
  },
  /** Takes back what was shown for chats that have been read. */
  async clear(roomIds: string[]): Promise<void> {
    if (!roomIds.length) return;
    if (platform === "mac") return tauriInvoke("notify_clear", { rooms: roomIds, all: false });
    if (platform === "ios") return KiteNative.clearNotifications({ roomIds });
    for (const id of roomIds) (shownHere.get(id)?.close(), shownHere.delete(id));
    const worker = await navigator.serviceWorker?.getRegistration();
    for (const n of (await worker?.getNotifications?.()) ?? []) if (roomIds.includes(n.tag)) n.close();
  },
};

/** Browsers can only mark as read, and only while a page is open. */
const given: Answer[] = [];
/** What people did on notifications. The apps keep each one until `done`, so nothing is lost when the page starts again. */
export const answers = {
  async waiting(): Promise<Answer[]> {
    if (platform === "ios") return (await KiteNative.answers()).answers;
    if (platform === "mac") return (await tauriInvoke<string[]>("notify_answers")).map((a) => JSON.parse(a) as Omit<Answer, "about"> & { about: string }).map((a) => ({ ...a, about: JSON.parse(a.about) as Notified }));
    return [...given];
  },
  async done(id: string): Promise<void> {
    if (platform === "ios") return KiteNative.answered({ id });
    if (platform === "mac") return tauriInvoke("notify_answered", { id });
    given.splice(given.findIndex((a) => a.id === id) >>> 0, 1);
  },
  /** The iPhone app calls the page by itself, see background.ts. */
  async onNew(cb: () => void): Promise<void> {
    if (platform === "mac") return void (await (await import("@tauri-apps/api/event")).listen("answered", cb));
    if (platform === "web") navigator.serviceWorker?.addEventListener("message", (e: MessageEvent<{ type?: string; about?: Notified }>) => {
      if (e.data.type !== "read" || !e.data.about) return;
      given.push({ id: crypto.randomUUID(), kind: "read", at: Date.now(), about: e.data.about });
      cb();
    });
  },
};

export interface Shared { files: File[]; text: string }
const fileAt = async (f: { path: string; name: string; type: string }) => new File([await (await fetch(Capacitor.convertFileSrc(f.path))).blob()], f.name, { type: f.type });
/** What someone chose to share to Kite in another app. Only the iPhone app offers itself there. */
export async function takeShared(): Promise<Shared | null> {
  if (platform !== "ios") return null;
  const { files = [], text = "" } = await KiteNative.takeShared();
  return files.length || text ? { files: await Promise.all(files.map(fileAt)), text } : null;
}

/** Opens a chat when the user taps a notification or a deep link in the native shells. */
export async function onNativeOpen(handlers: { room(about: Notified, account?: string): void; url(url: string): void }): Promise<void> {
  if (platform === "ios") {
    const [{ LocalNotifications }, { PushNotifications }, { App }] = await Promise.all([
      import("@capacitor/local-notifications"),
      import("@capacitor/push-notifications"),
      import("@capacitor/app"),
    ]);
    await LocalNotifications.addListener("localNotificationActionPerformed", (e) => {
      const about = e.notification.extra as (Partial<Notified> & { account?: string }) | undefined;
      if (about?.roomId) handlers.room({ roomId: about.roomId, eventId: about.eventId, threadId: about.threadId, reminder: about.reminder }, about.account);
    });
    await PushNotifications.addListener("pushNotificationActionPerformed", (e) => {
      const data = e.notification.data as { room_id?: string; event_id?: string; thread_id?: string; kite_account?: string; kite_call?: string } | undefined;
      if (data?.room_id) handlers.room({ roomId: data.room_id, eventId: data.event_id, threadId: data.thread_id, callId: data.kite_call }, data.kite_account);
    });
    await App.addListener("appUrlOpen", (e) => handlers.url(e.url));
  } else if (platform === "mac") {
    const { getCurrent, onOpenUrl } = await import("@tauri-apps/plugin-deep-link");
    await onOpenUrl((urls) => urls.forEach((u) => handlers.url(u)));
    // A link that started Kite came before this page. The answer stays the same after a reload, so it counts once.
    const first = sessionStorage.getItem("kite.openedWith") === null ? await getCurrent() : null;
    sessionStorage.setItem("kite.openedWith", "1");
    first?.forEach((u) => handlers.url(u));
    const { listen } = await import("@tauri-apps/api/event");
    const clicked = async () => {
      const about = await tauriInvoke<string | null>("notify_clicked");
      if (about) handlers.room(JSON.parse(about) as Notified);
    };
    await listen("notified", () => void clicked());
    // The click that started Kite came before this page.
    await clicked();
  } else {
    navigator.serviceWorker?.addEventListener("message", (e: MessageEvent<{ type?: string } & Partial<Notified>>) => {
      const { type, roomId, eventId, threadId, reminder } = e.data;
      if (type === "open-room" && roomId) handlers.room({ roomId, eventId, threadId, reminder });
    });
  }
}

/** Commands sent from the Mac menu bar. */
export async function onMenuCommand(cb: (cmd: string) => void): Promise<void> {
  if (platform !== "mac") return;
  const { listen } = await import("@tauri-apps/api/event");
  if (language === "uk") void tauriInvoke("menu_words", { words: MENU }).catch((e: unknown) => console.warn("The menu stays in English", e));
  await listen<string>("menu", (e) => cb(e.payload));
}

/** iOS shows its question only with `ask`. Otherwise this waits until someone has said yes. */
export async function registerForPush(ask: boolean, onToken: (token: string) => void, onError: (message: string) => void): Promise<() => void> {
  const { PushNotifications } = await import("@capacitor/push-notifications");
  const { receive } = await (ask ? PushNotifications.requestPermissions() : PushNotifications.checkPermissions());
  if (receive !== "granted") return () => undefined;
  const handles = [await PushNotifications.addListener("registration", (t) => onToken(t.value)), await PushNotifications.addListener("registrationError", (e) => onError(e.error))];
  await PushNotifications.register();
  return () => handles.forEach((h) => void h.remove());
}

/** Pushes that arrive while the app is open. */
export async function onPush(cb: (data: Record<string, unknown>) => void): Promise<() => void> {
  const { PushNotifications } = await import("@capacitor/push-notifications");
  const handle = await PushNotifications.addListener("pushNotificationReceived", (n) => cb((n.data ?? {}) as Record<string, unknown>));
  return () => void handle.remove();
}

/** Asks through iOS, because the gateway doesn't answer web pages. */
export async function askGateway(url: string, data: object): Promise<{ status: number; body: unknown }> {
  const { CapacitorHttp } = await import("@capacitor/core");
  const r = await CapacitorHttp.post({ url, data, headers: { "Content-Type": "application/json" }, connectTimeout: 15_000, readTimeout: 40_000 });
  let body: unknown = r.data;
  // Whatever stands in front of the gateway may answer with a web page.
  if (typeof body === "string") try { body = JSON.parse(body); } catch { body = null; }
  return { status: r.status, body };
}

export type FileSource = "camera" | "photos" | "files";
/** The iPhone app opens each of these by itself. In a browser the page's file field has to do. */
export const picksFiles = platform === "ios";
/**
 * Lets the person choose files. Nothing chosen gives an empty list. `onWait` is called when something was chosen and takes a
 * while to arrive, such as a video that is only in iCloud.
 */
export async function pickFiles(source: FileSource, o: { multiple?: boolean; video?: boolean; onWait?: () => void } = {}): Promise<File[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const heard = await KiteNative.addListener("filesChosen", () => (timer = setTimeout(() => o.onWait?.(), 700)));
  try {
    const { files } = await KiteNative.pickFiles({ source, multiple: !!o.multiple, video: !!o.video });
    return await Promise.all(files.map(fileAt));
  } finally {
    clearTimeout(timer);
    void heard.remove();
  }
}

let told = 0;
/** A finger that gets to the text field starts to pull the keyboard down, so the app has to know how tall the field is. */
export function setFieldHeight(height: number): void {
  if (platform === "ios" && height !== told) void KiteNative.fieldHeight({ height: (told = height) });
}

/** Follows the on-screen keyboard. */
export async function trackKeyboard(): Promise<void> {
  // The iPhone app gets these from its keyboard plugin, and tests send them.
  window.addEventListener("keyboardWillShow", (e) => slideKeyboard((e as Event & { keyboardHeight: number }).keyboardHeight));
  window.addEventListener("keyboardWillHide", () => slideKeyboard(0));
  window.addEventListener("keyboardPull", (e) => pullKeyboard((e as Event & { by: number }).by));
  if (platform === "ios") {
    const { Keyboard, KeyboardResize } = await import("@capacitor/keyboard");
    await Keyboard.setResizeMode({ mode: KeyboardResize.None });
    await Keyboard.setAccessoryBarVisible({ isVisible: false });
    return;
  }
  if (isTouch && window.visualViewport) {
    const vv = window.visualViewport;
    const update = () => {
      const h = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
      setKeyboard(h > 80 ? h : 0);
    };
    vv.addEventListener("resize", update);
  }
}

/** Also colours what shows behind the page, and the system's keyboard and alerts. */
export async function setStatusBarStyle(dark: boolean, mode: "system" | "light" | "dark", darkBackground: string): Promise<void> {
  if (platform !== "ios") return;
  void KiteNative.appearance({ mode, darkBackground });
  const { StatusBar, Style } = await import("@capacitor/status-bar");
  await StatusBar.setStyle({ style: dark ? Style.Dark : Style.Light });
}

export function isAppFocused(): boolean {
  return document.visibilityState === "visible" && (platform === "ios" || document.hasFocus());
}
let focused = isAppFocused();
let since = Date.now();
const look = () => {
  const now = isAppFocused();
  if (now && !focused) since = Date.now();
  focused = now;
};
for (const type of ["focus", "blur"]) window.addEventListener(type, look);
document.addEventListener("visibilitychange", look);
/** When the person last came back to Kite, or started it. What's older came while nobody was looking. */
export const lookingSince = () => since;

export interface Position {
  lat: number;
  lon: number;
  accuracy: number;
}
let macWatchers = 0;
/** Follows the device until the returned function is called. */
export function watchPosition(onPosition: (p: Position) => void, onError: (message: string) => void): () => void {
  const denied = tr`Allow location access to share where you are`;
  const failed = tr`Couldn't find your location`;
  if (platform === "ios") {
    let stopped = false;
    const id = KiteNative.watchLocation({}, (p, e) => {
      if (stopped) return;
      if (p) onPosition(p);
      else onError(e?.code === "DENIED" ? denied : failed);
    });
    return () => {
      stopped = true;
      void id.then((x) => KiteNative.clearLocation({ id: x }));
    };
  }
  if (platform === "mac") {
    let stopped = false;
    let unlisten: (() => void) | undefined;
    void (async () => {
      const { listen } = await import("@tauri-apps/api/event");
      unlisten = await listen<Partial<Position> & { error?: string }>("location", ({ payload: p }) => {
        if (stopped) return;
        if (p.error) onError(p.error === "DENIED" ? denied : failed);
        else onPosition(p as Position);
      });
      if (stopped) return unlisten();
      macWatchers++;
      await tauriInvoke("location_start");
    })().catch(() => onError(failed));
    return () => {
      if (stopped) return;
      stopped = true;
      if (!unlisten) return;
      unlisten();
      if (--macWatchers === 0) void tauriInvoke("location_stop");
    };
  }
  if (!navigator.geolocation) {
    queueMicrotask(() => onError(tr`Location isn't available on this device`));
    return () => undefined;
  }
  const id = navigator.geolocation.watchPosition(
    (p) => onPosition({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy }),
    (e) => onError(e.code === e.PERMISSION_DENIED ? denied : failed),
    { enableHighAccuracy: true, timeout: 15_000 },
  );
  return () => navigator.geolocation.clearWatch(id);
}
/** The apps go on asking for the location when the page reloads, as for another account. Nothing on the new page wants it. */
export function forgetOldWatches(): void {
  if (platform === "ios") void KiteNative.clearLocation({}).catch(() => undefined);
  if (platform === "mac") void tauriInvoke("location_stop").catch(() => undefined);
}
export function currentPosition(): Promise<Position> {
  return new Promise((resolve, reject) => {
    // The first callback can arrive before watchPosition has returned.
    let stop: (() => void) | undefined;
    let done = false;
    const end = (run: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      stop?.();
      run();
    };
    const timer = setTimeout(() => end(() => reject(new Error(tr`Couldn't find your location`))), 60_000);
    stop = watchPosition((p) => end(() => resolve(p)), (m) => end(() => reject(new Error(m))));
    if (done) stop();
  });
}

export interface SystemCallAction {
  id: string;
  action: "answer" | "end";
}
/** Why the ringing stops. "answered" is in Kite, "elsewhere" on another device. */
export type RingEnd = "local" | "remote" | "failed" | "unanswered" | "elsewhere" | "answered";
/**
 * The iPhone's own call screen (CallKit). It only rings: as long as it shows a call, iOS keeps the sound from the web view that
 * runs the call. See CallCentre.swift.
 */
export const systemCalls = {
  available: platform === "ios",
  /** Resolves to false when iOS won't show the call, for example because of Do Not Disturb. */
  ring: async (o: { id: string; name: string; video: boolean }) => (await KiteNative.callStart(o)).shown,
  /** Resolves when the sound is free for the call. */
  end: (id: string, reason: RingEnd) => KiteNative.callEnd({ id, reason }),
  /** Makes iOS forget who called, when signing out. */
  forget: () => KiteNative.callsForget(),
  onAction: (cb: (a: SystemCallAction) => void) => void KiteNative.addListener("callAction", cb),
};
