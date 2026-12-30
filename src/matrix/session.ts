import type { SignInWithQRSecrets as SecretsBundleJson } from "matrix-js-sdk/lib/rendezvous";
import { notifications, secureStore } from "@/platform";
import { forgetSettingsSync } from "./settingsSync";
import { forgetDrafts } from "@/drafts";
import { forgetLock } from "@/lock";
import { sealedWritten } from "@/sealed";
import { forgetCount } from "./counts";
import { forgetDraftSync } from "./draftSync";
import { clearMediaCache } from "./media";
import { forgetHistory } from "./offline";
import { forgetHeld } from "./held";
import { forgetSearch } from "./searchIndex";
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
  /** The device they belong to. Kite can be closed between writing these and writing the account. */
  of?: Pick<Account, "deviceId" | "baseUrl" | "oauthClientId">;
}

const ACCOUNTS = "kite.accounts";
export const PLACE = "kite.place";
const ACTIVE = "kite.active";
/** Where names of threads are kept, see threadMarks.ts. */
export const threadMarksKey = (userId: string) => `kite.threadMarks.${userId}`;
/** GIFs saved from encrypted chats, see stickers.ts. */
export const savedGifsKey = (userId: string) => `kite.savedGifs.${userId}`;
const pendingPrefix = (userId: string) => `kite.pending.${userId}.`;
export const secretKey = (userId: string) => `kite.session.${userId}`;
/** A new recovery key that nobody has saved yet. Kept with the other secrets, so that a restart doesn't lose it. */
export const newKeyName = (userId: string) => `kite.newKey.${userId}`;
/** Devices this account had here before, whose message keys haven't moved over yet. */
export const leftName = (userId: string) => `kite.left.${userId}`;
export interface Left { deviceId: string; storageKey: string }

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

/** The device to sign in as again, so that it can go on with the keys it has. Without a name it has to be the only one. */
export function keptDevice(server: { domain: string; baseUrl: string }, name?: string): string | undefined {
  const there = listAccounts().filter((a) => a.ended && (a.baseUrl === server.baseUrl || a.userId.endsWith(`:${server.domain}`)));
  const full = name?.trim().toLowerCase();
  const named = full && !full.includes("@", 1) ? there.filter((a) => [a.userId, a.userId.slice(1).split(":")[0]].some((n) => n!.toLowerCase() === full.replace(/^@(?!.*:)/, ""))) : there;
  return named.length === 1 ? named[0]!.deviceId : undefined;
}

/** What a device keeps in databases. */
export const cryptoPrefix = (a: Pick<Account, "userId" | "deviceId">) => `kite-crypto-${a.userId}-${a.deviceId}`;
export const storeName = (a: Account) => `kite-${a.userId}`;
const keyDatabases = (a: Pick<Account, "userId" | "deviceId">) => [`${cryptoPrefix(a)}::matrix-sdk-crypto`, `${cryptoPrefix(a)}::matrix-sdk-crypto-meta`];
export const databasesOf = (a: Account) => [...keyDatabases(a), `matrix-js-sdk:${storeName(a)}`];
/** A database that's still open goes when the page that has it open does. False if one is still there. */
export const deleteDatabases = async (names: string[]): Promise<boolean> => (await Promise.all(names.map((name) => new Promise<boolean>((resolve) => {
  const req = indexedDB.deleteDatabase(name);
  req.onsuccess = () => resolve(true);
  req.onerror = req.onblocked = () => resolve(false);
})))).every(Boolean);

export async function saveSession(account: Account, secrets: Omit<Secrets, "storageKey" | "of">): Promise<void> {
  const before = listAccounts().find((a) => a.userId === account.userId);
  const kept = before && (await loadSecrets(account.userId));
  const back = kept && before.deviceId === account.deviceId;
  if (before && !back) {
    // The server made a new device. The message keys of the last one stay until the new one has taken them over.
    if (kept) await secureStore.set(leftName(account.userId), JSON.stringify([...(await loadLeft(account.userId)), { deviceId: before.deviceId, storageKey: kept.storageKey }] satisfies Left[]));
    await deleteDatabases(kept ? [`matrix-js-sdk:${storeName(before)}`] : databasesOf(before));
  }
  const storageKey = back ? kept.storageKey : randomBase64(32);
  await secureStore.set(secretKey(account.userId), JSON.stringify({ ...secrets, storageKey, of: { deviceId: account.deviceId, baseUrl: account.baseUrl, oauthClientId: account.oauthClientId } } satisfies Secrets));
  writeAccounts([...listAccounts().filter((a) => a.userId !== account.userId), account]);
  setActiveAccount(account.userId);
}

export async function loadSecrets(userId: string): Promise<Secrets | null> {
  const raw = await secureStore.get(secretKey(userId));
  return raw ? (JSON.parse(raw) as Secrets) : null;
}

export async function loadLeft(userId: string): Promise<Left[]> {
  const raw = await secureStore.get(leftName(userId));
  return raw ? (JSON.parse(raw) as Left[]) : [];
}
/** Hands each earlier device's databases to `move`, and deletes them once that has worked. */
export async function moveLeft(userId: string, move: (left: Left, prefix: string) => Promise<void>): Promise<void> {
  for (const left of await loadLeft(userId)) {
    const of = { userId, deviceId: left.deviceId };
    const there = (await indexedDB.databases()).some((d) => d.name === keyDatabases(of)[0]);
    if (there) await move(left, cryptoPrefix(of));
    const rest = (await loadLeft(userId)).filter((l) => l.deviceId !== left.deviceId);
    await (rest.length ? secureStore.set(leftName(userId), JSON.stringify(rest)) : secureStore.remove(leftName(userId)));
    await deleteDatabases(keyDatabases(of));
  }
}

/** A server may leave out the refresh token when it stays the same. Forgetting the old one would end the session later. */
export async function updateTokens(userId: string, tokens: { accessToken: string; refreshToken?: string }): Promise<string | undefined> {
  const secrets = await loadSecrets(userId);
  const refreshToken = tokens.refreshToken ?? secrets?.refreshToken;
  if (secrets) await secureStore.set(secretKey(userId), JSON.stringify({ ...secrets, ...tokens, refreshToken }));
  return refreshToken;
}

/** Removes everything about an account that isn't running. */
export async function removeKept(account: Account): Promise<void> {
  await deleteDatabases(databasesOf(account));
  await clearMediaCache().catch(() => undefined);
  await forgetThreads(account.userId).catch(() => undefined);
  await forgetHistory(account.userId).catch(() => undefined);
  await forgetSearch(account.userId).catch(() => undefined);
  await forgetAccount(account.userId);
}

/** `keepNewKey`: the server ended the session, and nobody has saved the recovery key yet. It still opens the backup. */
export async function forgetAccount(userId: string, keepNewKey = false): Promise<void> {
  forgetSettingsSync(userId);
  const tag = listAccounts().find((a) => a.userId === userId)?.pushTag;
  if (tag) await notifications.forgetReminders(tag).catch((e: unknown) => console.warn("Could not take back the reminders", e));
  const left = await loadLeft(userId).catch(() => []);
  await secureStore.remove(secretKey(userId));
  await secureStore.remove(leftName(userId));
  if (keepNewKey) noteOrphan(userId);
  else await secureStore.remove(newKeyName(userId));
  await deleteDatabases(left.flatMap((l) => keyDatabases({ userId, deviceId: l.deviceId })));
  await forgetCount(userId);
  localStorage.removeItem(threadMarksKey(userId));
  localStorage.removeItem(savedGifsKey(userId));
  forgetDrafts(userId);
  forgetDraftSync(userId);
  localStorage.removeItem(`kite.receipts.${userId}`);
  localStorage.removeItem(`kite.reminded.${userId}`);
  forgetHeld(userId);
  // Which chat was open, see background.ts.
  if (localStorage.getItem(PLACE)?.includes(JSON.stringify(userId))) localStorage.removeItem(PLACE);
  const rest = listAccounts().filter((a) => a.userId !== userId);
  // "@a:x" and a full stop also begin the names of "@a:x.org".
  const others = rest.map((a) => pendingPrefix(a.userId)).filter((p) => p.startsWith(pendingPrefix(userId)));
  for (const key of Object.keys(localStorage)) if (key.startsWith(pendingPrefix(userId)) && !others.some((p) => key.startsWith(p))) localStorage.removeItem(key);
  // Its passcode first, or it could be left without its account.
  await forgetLock(userId, rest.length);
  writeAccounts(rest);
  if (localStorage.getItem(ACTIVE) === userId) {
    if (rest[0]) setActiveAccount(rest[0].userId);
    else localStorage.removeItem(ACTIVE);
  }
  await sealedWritten();
}
const ORPHANS = "kite.orphans";
/** Accounts that are gone, but have a recovery key in the Keychain that nobody has saved. */
export const orphans = (): string[] => JSON.parse(localStorage.getItem(ORPHANS) ?? "[]") as string[];
const noteOrphan = (userId: string) => localStorage.setItem(ORPHANS, JSON.stringify([...new Set([...orphans(), userId])]));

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
