/** Downloading, decrypting and caching media, plus the encryption used for uploads. */
import { tr } from "@/i18n";
import type { MatrixClient } from "matrix-js-sdk";
import type { EncryptedFile } from "matrix-js-sdk/lib/types";
import { useEffect, useState } from "react";
import { getClient } from "./client";
import { base64ToBytes } from "./session";

export type MediaSource = { mxc: string; file?: undefined } | { file: EncryptedFile; mxc?: undefined };
export interface ThumbSize {
  w: number;
  h: number;
  crop?: boolean;
}

/** The mxc or encrypted file of a media message, as a source. */
export function sourceOf(content: Record<string, any>): MediaSource | null {
  if (content.file && typeof (content.file as EncryptedFile).url === "string") return { file: content.file as EncryptedFile };
  return typeof content.url === "string" && content.url.startsWith("mxc://") ? { mxc: content.url } : null;
}
export function thumbOf(info: Record<string, any> | undefined): MediaSource | null {
  return info ? sourceOf({ url: info.thumbnail_url, file: info.thumbnail_file }) : null;
}

/* ---------- persistent byte cache ---------- */

const DB = "kite-media";
const STORE = "blobs";
let dbPromise: Promise<IDBDatabase> | null = null;
function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      const s = req.result.createObjectStore(STORE, { keyPath: "key" });
      s.createIndex("used", "used");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}
interface Row {
  key: string;
  data: ArrayBuffer;
  type: string;
  size: number;
  used: number;
}
function tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const req = run(db.transaction(STORE, mode).objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}
export async function mediaCacheSize(): Promise<{ bytes: number; count: number }> {
  let bytes = 0;
  let count = 0;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const req = db.transaction(STORE).objectStore(STORE).openCursor();
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return resolve();
      bytes += (c.value as Row).size;
      count++;
      c.continue();
    };
    req.onerror = () => reject(req.error);
  });
  return { bytes, count };
}
export async function clearMediaCache(): Promise<void> {
  await tx("readwrite", (s) => s.clear());
}
/** Drops the least recently used files until the cache fits. */
export async function trimMediaCache(maxBytes: number): Promise<void> {
  let { bytes } = await mediaCacheSize();
  if (bytes <= maxBytes) return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const req = db.transaction(STORE, "readwrite").objectStore(STORE).index("used").openCursor();
    req.onsuccess = () => {
      const c = req.result;
      if (!c || bytes <= maxBytes) return resolve();
      bytes -= (c.value as Row).size;
      c.delete();
      c.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

/* ---------- downloads ---------- */

export type Progress = (loaded: number, total: number) => void;

async function fetchBytes(client: MatrixClient, mxc: string, thumb?: ThumbSize, onProgress?: Progress, signal?: AbortSignal): Promise<{ data: ArrayBuffer; type: string }> {
  const key = `${mxc}${thumb ? `#${thumb.w}x${thumb.h}${thumb.crop ? "c" : ""}` : ""}`;
  const hit = await tx<Row | undefined>("readonly", (s) => s.get(key) as IDBRequest<Row | undefined>).catch(() => undefined);
  if (hit) {
    if (Date.now() - hit.used > 86_400_000) void tx("readwrite", (s) => s.put({ ...hit, used: Date.now() })).catch(() => undefined);
    return hit;
  }
  const url = client.mxcUrlToHttp(mxc, thumb?.w, thumb?.h, thumb ? (thumb.crop ? "crop" : "scale") : undefined, false, true, true);
  if (!url) throw new Error(tr`Invalid media address`);
  // Kite has a store of its own for this, which it can empty. The browser's would outlive the account.
  const res = await fetch(url, { headers: { Authorization: `Bearer ${client.getAccessToken()}` }, signal, cache: "no-store" });
  if (!res.ok) throw new Error(res.status === 404 ? tr`This file is no longer available` : tr`Download failed (${res.status})`);
  const type = res.headers.get("content-type") ?? "application/octet-stream";
  let data: ArrayBuffer;
  const total = Number(res.headers.get("content-length") ?? 0);
  if (onProgress && res.body) {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.length;
      onProgress(loaded, total);
    }
    data = await new Blob(chunks as BlobPart[]).arrayBuffer();
  } else data = await res.arrayBuffer();
  if (data.byteLength < 100 * 1024 * 1024) {
    void tx("readwrite", (s) => s.put({ key, data, type, size: data.byteLength, used: Date.now() } satisfies Row)).catch(() => undefined);
  }
  return { data, type };
}

/** Types that are safe to hand to the browser. Anything else (HTML, SVG) becomes a plain download. */
const SAFE_TYPES = /^(image\/(png|jpe?g|gif|webp|avif|bmp|heic|heif|apng)|video\/(mp4|webm|ogg|quicktime|x-m4v)|audio\/[\w.+-]+|application\/(pdf|ogg))$/;
export function safeType(type: string | undefined): string {
  const base = (type ?? "").split(";")[0]!.trim().toLowerCase();
  if (base === "application/ogg") return "audio/ogg";
  return SAFE_TYPES.test(base) ? base : "application/octet-stream";
}

export async function downloadBlob(source: MediaSource, opts: { mimetype?: string; thumb?: ThumbSize; onProgress?: Progress; signal?: AbortSignal } = {}): Promise<Blob> {
  const client = getClient();
  if (source.file) {
    const { data } = await fetchBytes(client, source.file.url, undefined, opts.onProgress, opts.signal);
    return new Blob([await decryptAttachment(data, source.file)], { type: safeType(opts.mimetype) });
  }
  const { data, type } = await fetchBytes(client, source.mxc, opts.thumb, opts.onProgress, opts.signal);
  return new Blob([data], { type: safeType(opts.thumb ? type : (opts.mimetype ?? type)) });
}

/* ---------- object URLs, shared and reference counted ---------- */

interface UrlEntry {
  promise: Promise<string>;
  url?: string;
  refs: number;
  timer?: ReturnType<typeof setTimeout>;
  progress: Set<Progress>;
}
const urls = new Map<string, UrlEntry>();
const urlKey = (s: MediaSource, thumb?: ThumbSize) => `${s.file?.url ?? s.mxc}|${thumb ? `${thumb.w}x${thumb.h}` : ""}`;

function acquire(source: MediaSource, thumb: ThumbSize | undefined, mimetype: string | undefined, onProgress?: Progress): UrlEntry {
  const key = urlKey(source, thumb);
  let e = urls.get(key);
  if (!e) {
    const progress = new Set<Progress>();
    const entry: UrlEntry = {
      refs: 0,
      progress,
      promise: downloadBlob(source, { thumb, mimetype, onProgress: (l, t) => progress.forEach((p) => p(l, t)) }).then((blob) => {
        entry.url = URL.createObjectURL(blob);
        return entry.url;
      }),
    };
    entry.promise.catch(() => urls.delete(key));
    urls.set(key, entry);
    e = entry;
  }
  clearTimeout(e.timer);
  e.refs++;
  if (onProgress) e.progress.add(onProgress);
  return e;
}
function release(source: MediaSource, thumb: ThumbSize | undefined, onProgress?: Progress): void {
  const key = urlKey(source, thumb);
  const e = urls.get(key);
  if (!e) return;
  e.refs--;
  if (onProgress) e.progress.delete(onProgress);
  if (e.refs > 0) return;
  // Keep it briefly: scrolling back and forth shouldn't decrypt again.
  e.timer = setTimeout(() => {
    if (e.refs > 0) return;
    urls.delete(key);
    if (e.url) URL.revokeObjectURL(e.url);
  }, 60_000);
}

/** Lets go of pictures and videos that aren't on screen. They're still stored on the device. */
export function freeMedia(): void {
  for (const [key, e] of urls) {
    if (e.refs > 0 || !e.url) continue;
    clearTimeout(e.timer);
    urls.delete(key);
    URL.revokeObjectURL(e.url);
  }
}

export interface MediaState {
  url: string | null;
  error: string | null;
  progress: number;
}
export function useMedia(
  source: MediaSource | null,
  opts: { thumb?: ThumbSize; mimetype?: string; enabled?: boolean } = {},
): MediaState {
  const enabled = opts.enabled !== false;
  const key = source && enabled ? urlKey(source, opts.thumb) : null;
  const [state, setState] = useState<MediaState & { key: string | null }>(() => ({
    key,
    url: key ? (urls.get(key)?.url ?? null) : null,
    error: null,
    progress: 0,
  }));
  useEffect(() => {
    if (!key || !source) return;
    let live = true;
    const { thumb } = opts;
    const onProgress: Progress = (l, t) => live && setState((s) => ({ ...s, key, progress: t ? l / t : 0 }));
    const e = acquire(source, thumb, opts.mimetype, onProgress);
    if (e.url) setState({ key, url: e.url, error: null, progress: 1 });
    else {
      setState({ key, url: null, error: null, progress: 0 });
      e.promise.then(
        (url) => live && setState({ key, url, error: null, progress: 1 }),
        (err: Error) => live && setState({ key, url: null, error: err.message, progress: 0 }),
      );
    }
    return () => {
      live = false;
      release(source, thumb, onProgress);
    };
    // The key identifies source and size.
  }, [key]);
  return state.key === key ? state : { url: null, error: null, progress: 0 };
}

/* ---------- attachment encryption (AES-CTR, per the Matrix spec) ---------- */

const b64 = (bytes: Uint8Array) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const unpad = (s: string) => s.replace(/=+$/, "");
const toUrlSafe = (s: string) => unpad(s).replace(/\+/g, "-").replace(/\//g, "_");
const fromUnpadded = (s: string) => base64ToBytes(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "="));

export async function encryptAttachment(data: ArrayBuffer): Promise<{ data: ArrayBuffer; file: Omit<EncryptedFile, "url"> }> {
  const iv = new Uint8Array(16);
  crypto.getRandomValues(iv.subarray(0, 8)); // The lower 64 bits are the block counter and start at zero.
  const rawKey = crypto.getRandomValues(new Uint8Array(32));
  const key = await crypto.subtle.importKey("raw", rawKey, "AES-CTR", false, ["encrypt"]);
  const encrypted = await crypto.subtle.encrypt({ name: "AES-CTR", counter: iv, length: 64 }, key, data);
  const hash = await crypto.subtle.digest("SHA-256", encrypted);
  return {
    data: encrypted,
    file: {
      v: "v2",
      key: { alg: "A256CTR", ext: true, k: toUrlSafe(b64(rawKey)), key_ops: ["encrypt", "decrypt"], kty: "oct" },
      iv: unpad(b64(iv)),
      hashes: { sha256: unpad(b64(new Uint8Array(hash))) },
    },
  };
}

export async function decryptAttachment(data: ArrayBuffer, file: EncryptedFile): Promise<ArrayBuffer> {
  const hash = unpad(b64(new Uint8Array(await crypto.subtle.digest("SHA-256", data))));
  if (hash !== unpad(file.hashes.sha256 ?? "")) throw new Error(tr`This file was damaged or tampered with`);
  const key = await crypto.subtle.importKey("raw", fromUnpadded(file.key.k), "AES-CTR", false, ["decrypt"]);
  return crypto.subtle.decrypt({ name: "AES-CTR", counter: fromUnpadded(file.iv), length: 64 }, key, data);
}
