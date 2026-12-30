import type { PersistStorage } from "zustand/middleware";
import { secureStore } from "./platform";

/**
 * What Kite writes down in plain words by itself, such as drafts, is encrypted on the device. The key is in the Keychain. In
 * a browser it's next to the text, like everything else there.
 */
const KEY = "kite.sealKey";
const b64 = (bytes: Uint8Array) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));
const bytesOf = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

let key: Promise<CryptoKey> | null = null;
const getKey = () => (key ??= (async () => {
  let raw = await secureStore.get(KEY);
  if (!raw) await secureStore.set(KEY, (raw = b64(crypto.getRandomValues(new Uint8Array(32)))));
  return crypto.subtle.importKey("raw", bytesOf(raw), "AES-GCM", false, ["encrypt", "decrypt"]);
})().catch((e: unknown) => {
  key = null;
  throw e;
}));

export async function seal(text: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await getKey(), new TextEncoder().encode(text));
  return `${b64(iv)}.${b64(new Uint8Array(data))}`;
}
export async function unseal(sealed: string): Promise<string> {
  const [iv, data] = sealed.split(".") as [string, string];
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytesOf(iv) }, await getKey(), bytesOf(data)));
}
/** The same for what goes into a database. It takes bytes as they are, and turning a lot of them into text is slow. */
export async function sealBytes(text: string): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await getKey(), new TextEncoder().encode(text)));
  const all = new Uint8Array(12 + data.length);
  all.set(iv);
  all.set(data, 12);
  return all;
}
export const unsealBytes = async (all: Uint8Array): Promise<string> =>
  new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: all.slice(0, 12) }, await getKey(), all.slice(12)));
export async function forgetSealKey(): Promise<void> {
  key = null;
  await secureStore.remove(KEY);
}

const waiting = new Map<string, unknown>();
let writing: Promise<void> = Promise.resolve();
/** Encrypting takes a moment, so wait for this before the page goes. */
export const sealedWritten = () => writing;
/** Loads the page again, once what someone has just typed is stored. */
export async function reload(): Promise<void> {
  await Promise.race([sealedWritten(), new Promise((r) => setTimeout(r, 2000))]);
  location.reload();
}
/** Stores that couldn't be read, though something is there. Writing them would replace what may be readable next time. */
const unread = new Set<string>();
/** Stores whose newest text isn't on the device. */
const unwritten = new Set<string>();
export const isWritten = async (name: string) => (await writing, !unwritten.has(name) && !unread.has(name));
const TRIES = 3;
/** Null if the key doesn't fit, as after moving to another device. Throws when the Keychain doesn't answer. */
async function read(raw: string): Promise<string | null> {
  for (let i = 1; ; i++) {
    try {
      await getKey();
      break;
    } catch (e) {
      if (i === TRIES) throw e;
      await new Promise((r) => setTimeout(r, 400 * i));
    }
  }
  return unseal(raw).catch(() => null);
}

/** For a store that is written encrypted. It's empty until `rehydrate`. */
export const sealedStorage = <T>(): PersistStorage<T> => ({
  getItem: async (name) => {
    const raw = localStorage.getItem(name);
    if (!raw) return null;
    // From before Kite encrypted it.
    if (raw.startsWith("{")) return JSON.parse(raw) as { state: T; version?: number };
    unread.add(name);
    const text = await read(raw);
    unread.delete(name);
    return text ? (JSON.parse(text) as { state: T; version?: number }) : null;
  },
  setItem: (name, value) => {
    if (unread.has(name)) return;
    waiting.set(name, value);
    unwritten.add(name);
    // One at a time, and only the newest: someone typing changes a draft faster than the disk needs to know.
    return (writing = writing.then(async () => {
      if (!waiting.has(name)) return;
      const now = waiting.get(name);
      waiting.delete(name);
      localStorage.setItem(name, await seal(JSON.stringify(now)));
      if (!waiting.has(name)) unwritten.delete(name);
    }).catch((e: unknown) => console.warn(`Could not write ${name}`, e)));
  },
  removeItem: (name) => localStorage.removeItem(name),
});
