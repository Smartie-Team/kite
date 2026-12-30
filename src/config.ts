/** Everything you would change to rebrand or redeploy the app lives here. */
export const APP_NAME = "Kite";
export const APP_ID = "app.kite.matrix";
/** Custom URL scheme used by the native shells for sign-in callbacks and chat links. */
export const URL_SCHEME = "example.kite.matrix";
export const APP_HOMEPAGE = import.meta.env.VITE_HOMEPAGE ?? "https://kite.example";
/** Where people find the source of the app they have. The licence asks for that, so set your own before you give a changed app to others. */
export const SOURCE_URL = import.meta.env.VITE_SOURCE_URL ?? "https://github.com/Smartie-Team/kite";
export const DEFAULT_HOMESERVER = import.meta.env.VITE_DEFAULT_HOMESERVER ?? "matrix.org";
export const SUGGESTED_HOMESERVERS = ["matrix.org", "mozilla.org", "tchncs.de"];
/** A Sygnal instance holding this app's APNs key. Empty disables remote push. */
export const PUSH_GATEWAY_URL = import.meta.env.VITE_PUSH_GATEWAY_URL ?? "";
export const PUSH_APP_ID = import.meta.env.VITE_PUSH_APP_ID ?? "app.kite.matrix.ios";
export const MAP_STYLE_LIGHT = import.meta.env.VITE_MAP_STYLE ?? "https://tiles.openfreemap.org/styles/liberty";
export const MAP_STYLE_DARK = import.meta.env.VITE_MAP_STYLE_DARK ?? "https://tiles.openfreemap.org/styles/dark";

/** Account data and content keys owned by this app. */
export const KEYS = {
  /** The words of a voice message with their times, next to the text itself. */
  transcript: "app.kite.transcript",
  folders: "app.kite.folders",
  /** Settings that are the same on all devices, see settingsSync.ts. */
  settings: "app.kite.settings",
  /** On a chat: from when on a new message takes it out of the archive. */
  archived: "app.kite.archived",
  /** Messages to come back to, and when. See reminders.ts. */
  reminders: "app.kite.reminders",
  savedMessages: "app.kite.saved_messages",
  savedGifs: "app.kite.saved_gifs",
  forwarded: "app.kite.forwarded_from",
  moved: "app.kite.moved_from",
  roundVideo: "app.kite.round_video",
} as const;
