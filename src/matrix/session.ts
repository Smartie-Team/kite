import type { SignInWithQRSecrets as SecretsBundleJson } from "matrix-js-sdk/lib/rendezvous";
import { secureStore } from "@/platform";
import { forgetSettingsSync } from "./settingsSync";
import { forgetDrafts } from "@/settings";
import { forgetHistory } from "./offline";
import { forgetHeld } from "./held";
import { forgetThreads } from "./threadStore";

/** What we remember about a signed-in account. Tokens are kept apart, in the platform secure store. */
export interface Account {
  userId: string;
  deviceId: string;
  baseUrl: string;
  oauthClientId?: string;
  displayName?: string;
  avatarMxc?: string;
  /** The server ended the session but lets this device back in. Its messages and keys stay here until then. */
  ended?: boolean;
  /** Says in a push which account it is for. A random word, so nobody else learns anything from it. */
  pushTag?: string;
}
export interface Secrets {
  accessToken: string;
  refreshToken?: string;
  /** Encrypts the end-to-end encryption database at rest. */
  storageKey: string;
}

const ACCOUNTS = "kite.accounts";
const ACTIVE = "kite.active";
/** Where names of threads are kept, see threadMarks.ts. */
export const threadMarksKey = (userId: string) => `kite.threadMarks.${userId}`;
/** GIFs saved from encrypted chats, see stickers.ts. */
export const savedGifsKey = (userId: string) => `kite.savedGifs.${userId}`;
const pendingPrefix = (userId: string) => `kite.pending.${userId}.`;
const secretKey = (userId: string) => `kite.session.${userId}`;

export function listAccounts(): Account[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(ACCOUNTS) ?? "[]");
    return Array.isArray(parsed) ? (parsed as Account[]) : [];
  } catch {
    return [];
  }
}

function writeAccounts(accounts: Account[]): void {
  localStorage.setItem(ACCOUNTS, JSON.stringify(accounts));
}

export function activeAccount(): Account | undefined {
  const accounts = listAccounts();
  return accounts.find((a) => a.userId === localStorage.getItem(ACTIVE)) ?? accounts[0];
}

export function setActiveAccount(userId: string): void {
  localStorage.setItem(ACTIVE, userId);
}

export function updateAccount(userId: string, patch: Partial<Account>): void {
  writeAccounts(listAccounts().map((a) => (a.userId === userId ? { ...a, ...patch } : a)));
}

/** The device to sign in as again, so that it can go on with the keys it has. */
export function keptDevice(server: { domain: string; baseUrl: string }): string | undefined {
  return listAccounts().find((a) => a.ended && (a.baseUrl === server.baseUrl || a.userId.endsWith(`:${server.domain}`)))?.deviceId;
}

/** What a device keeps in databases. */
export const cryptoPrefix = (a: Account) => `kite-crypto-${a.userId}-${a.deviceId}`;
export const storeName = (a: Account) => `kite-${a.userId}`;
async function deleteDatabases(a: Account): Promise<void> {
  const names = [`${cryptoPrefix(a)}::matrix-sdk-crypto`, `${cryptoPrefix(a)}::matrix-sdk-crypto-meta`, `matrix-js-sdk:${storeName(a)}`];
  await Promise.all(names.map((name) => new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(name);
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  })));
}

export async function saveSession(account: Account, secrets: Omit<Secrets, "storageKey">): Promise<void> {
  const before = listAccounts().find((a) => a.userId === account.userId);
  const kept = before && (await loadSecrets(account.userId));
  const back = kept && before.deviceId === account.deviceId;
  // Another device can't use what the last one left.
  if (before && !back) await deleteDatabases(before);
  const storageKey = back ? kept.storageKey : randomBase64(32);
  await secureStore.set(secretKey(account.userId), JSON.stringify({ ...secrets, storageKey } satisfies Secrets));
  writeAccounts([...listAccounts().filter((a) => a.userId !== account.userId), account]);
  setActiveAccount(account.userId);
}

export async function loadSecrets(userId: string): Promise<Secrets | null> {
  const raw = await secureStore.get(secretKey(userId));
  return raw ? (JSON.parse(raw) as Secrets) : null;
}

export async function updateTokens(userId: string, tokens: { accessToken: string; refreshToken?: string }): Promise<void> {
  const secrets = await loadSecrets(userId);
  if (!secrets) return;
  await secureStore.set(secretKey(userId), JSON.stringify({ ...secrets, ...tokens }));
}

/** Removes everything about an account that isn't running. */
export async function removeKept(account: Account): Promise<void> {
  await deleteDatabases(account);
  await forgetThreads(account.userId).catch(() => undefined);
  await forgetHistory(account.userId).catch(() => undefined);
  await forgetAccount(account.userId);
}

export async function forgetAccount(userId: string): Promise<void> {
  forgetSettingsSync(userId);
  await secureStore.remove(secretKey(userId));
  localStorage.removeItem(threadMarksKey(userId));
  localStorage.removeItem(savedGifsKey(userId));
  forgetDrafts(userId);
  localStorage.removeItem(`kite.receipts.${userId}`);
  forgetHeld(userId);
  for (const key of Object.keys(localStorage)) if (key.startsWith(pendingPrefix(userId))) localStorage.removeItem(key);
  const rest = listAccounts().filter((a) => a.userId !== userId);
  writeAccounts(rest);
  if (localStorage.getItem(ACTIVE) === userId) {
    if (rest[0]) setActiveAccount(rest[0].userId);
    else localStorage.removeItem(ACTIVE);
  }
}

/** Where the SDK keeps messages that couldn't be sent. Its own names for them are the same for every account. */
export const pendingStorage = (userId: string) => ({
  getItem: (key: string) => localStorage.getItem(pendingPrefix(userId) + key),
  setItem: (key: string, value: string) => localStorage.setItem(pendingPrefix(userId) + key, value),
  removeItem: (key: string) => localStorage.removeItem(pendingPrefix(userId) + key),
}) as Storage;

export function pushTag(userId: string): string {
  const known = listAccounts().find((a) => a.userId === userId)?.pushTag;
  if (known) return known;
  const tag = crypto.randomUUID();
  updateAccount(userId, { pushTag: tag });
  return tag;
}

export function randomBase64(bytes: number): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(bytes))));
}

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Encryption secrets from a QR sign-in, held in memory until the client has started. */
let secretsBundle: { userId: string; bundle: SecretsBundleJson } | null = null;
export function keepSecretsBundle(userId: string, bundle: SecretsBundleJson): void {
  secretsBundle = { userId, bundle };
}
export function takeSecretsBundle(userId: string): SecretsBundleJson | null {
  const kept = secretsBundle?.userId === userId ? secretsBundle.bundle : null;
  secretsBundle = null;
  return kept;
}
