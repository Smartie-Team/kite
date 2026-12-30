import { tr } from "@/i18n";
import { ClientEvent, ClientPrefix, Method, type MatrixClient, type MatrixError, type MatrixEvent } from "matrix-js-sdk";
import {
  CryptoEvent,
  decodeRecoveryKey,
  deriveRecoveryKeyFromPassphrase,
  type CryptoApi,
  type CryptoCallbacks,
  type GeneratedSecretStorageKey,
  type KeyBackupInfo,
  type VerificationRequest,
} from "matrix-js-sdk/lib/crypto-api";
import type { UIAuthCallback } from "matrix-js-sdk";
import type { SecretStorageKeyDescription } from "matrix-js-sdk/lib/secret-storage";
import decrypt from "matrix-js-sdk/lib/utils/decryptAESSecretStorageItem";
import type { CryptoBackend } from "matrix-js-sdk/lib/common-crypto/CryptoBackend";
import { create } from "zustand";
import { takeRecentPassword } from "./auth";
import { onReturn, secureStore } from "@/platform";
import { newKeyName } from "./session";
import { requestPassword } from "./uia";
import { toast } from "@/ui/store";

/**
 * unknown: still checking.
 * setup: the account has never had encryption identity keys.
 * verify: another device holds the keys and this one is not trusted yet.
 * history: the server has a backup of message keys that this device can't open. Only the recovery key can.
 * backup: trusted, but there is no recovery key, so signing out everywhere loses history.
 */
export type CryptoStatus = "unknown" | "setup" | "verify" | "history" | "backup" | "ready";

interface CryptoState {
  status: CryptoStatus;
  /** A freshly generated recovery key the user has not confirmed saving. */
  newRecoveryKey: string | null;
  /** Encryption is being set up, or a new key is on its way to the server. */
  making: boolean;
  request: VerificationRequest | null;
}
const NOTHING: CryptoState = { status: "unknown", newRecoveryKey: null, making: false, request: null };
export const useCryptoStore = create<CryptoState>(() => NOTHING);
/** Clients that have ended. What they still find out is about an account that's no longer on the screen. */
const ended = new WeakSet<MatrixClient>();
const tell = (client: MatrixClient, news: Partial<CryptoState>) => void (ended.has(client) || useCryptoStore.setState(news));

let cachedKey: { keyId: string; key: Uint8Array<ArrayBuffer> } | null = null;

export const cryptoCallbacks: CryptoCallbacks = {
  getSecretStorageKey: async ({ keys }) => (cachedKey && cachedKey.keyId in keys ? [cachedKey.keyId, cachedKey.key] : null),
  cacheSecretStorageKey: (keyId, _info, key) => {
    cachedKey = { keyId, key };
  },
};

function uiaCallback(client: MatrixClient, knownPassword: string | null): UIAuthCallback<void> {
  return async (makeRequest) => {
    try {
      await makeRequest(null);
    } catch (e) {
      const data = (e as { data?: { session?: string; flows?: { stages: string[] }[] } }).data;
      if (!data?.flows) throw e;
      if (!data.flows.some((f) => f.stages.includes("m.login.password"))) {
        throw new Error(tr`Your server needs you to approve this on its account page first.`);
      }
      const password = knownPassword ?? (await requestPassword(tr`Confirm your password to set up encryption`));
      await makeRequest({
        type: "m.login.password",
        identifier: { type: "m.id.user", user: client.getSafeUserId() },
        password,
        session: data.session,
      } as never);
    }
  };
}

export async function refreshCryptoStatus(client: MatrixClient): Promise<CryptoStatus> {
  clearTimeout(askAgain);
  const crypto = client.getCrypto();
  if (!crypto) return "unknown";
  try {
    const status = await readStatus(client, crypto);
    tell(client, { status });
    return status;
  } catch (e) {
    // Without an answer nobody knows. Guessing "no backup" would talk people into replacing a key that works.
    console.warn("Couldn't check encryption, asking again soon", e);
    if (!ended.has(client)) askAgain = setTimeout(() => void refreshCryptoStatus(client), ASK_AGAIN_MS);
    return useCryptoStore.getState().status;
  }
}
let askAgain: ReturnType<typeof setTimeout> | undefined;
const ASK_AGAIN_MS = 8000;

/**
 * The backup of message keys, straight from the server. Throws when the server can't be asked. The SDK remembers its last
 * answer and says "no backup" when a request failed. Believing that would delete a good backup to make room for a new one.
 */
async function backupOnServer(client: MatrixClient): Promise<KeyBackupInfo | null> {
  try {
    return await client.http.authedRequest<KeyBackupInfo>(Method.Get, "/room_keys/version", undefined, undefined, { prefix: ClientPrefix.V3 });
  } catch (e) {
    if ((e as MatrixError).errcode === "M_NOT_FOUND") return null;
    throw e;
  }
}
/** Whether this device has the key to that very backup, and not to one from before. */
const opens = async (client: MatrixClient, backup: KeyBackupInfo) => (await client.getCrypto()!.isKeyBackupTrusted(backup)).matchesDecryptionKey;

async function readOnServer<T extends object>(client: MatrixClient, type: string): Promise<Partial<T>> {
  try {
    return await client.http.authedRequest(Method.Get, `/user/${encodeURIComponent(client.getSafeUserId())}/account_data/${encodeURIComponent(type)}`, undefined, undefined, { prefix: ClientPrefix.V3 });
  } catch (e) {
    if ((e as MatrixError).errcode === "M_NOT_FOUND") return {};
    throw e;
  }
}

interface Sealed { iv: string; ciphertext: string; mac: string }
const BACKUP_SECRET = "m.megolm_backup.v1";
const SECRETS = ["m.cross_signing.master", "m.cross_signing.self_signing", "m.cross_signing.user_signing", BACKUP_SECRET];
/** What the server keeps under one recovery key. Null where something is missing. */
const sealedUnder = (client: MatrixClient, keyId: string) => Promise.all(SECRETS.map(async (type) => {
  const { [keyId]: it } = (await readOnServer<{ encrypted?: Record<string, Partial<Sealed>> }>(client, type)).encrypted ?? {};
  return it?.iv && it.ciphertext && it.mac ? (it as Sealed) : null;
}));
/**
 * Whether the server holds everything a recovery key opens. After a restart the SDK answers from what was saved on the
 * device, which can be older than the key. Believing it would offer a new key and make the one someone wrote down useless.
 */
async function recoveryOnServer(client: MatrixClient): Promise<boolean> {
  const { key } = await readOnServer<{ key?: string }>(client, "m.secret_storage.default_key");
  return !!key && (await sealedUnder(client, key)).every(Boolean);
}
/**
 * What a recovery key is worth right now. The server takes its description first and the secrets after that, one by one. If
 * Kite is closed in between, there's a key that is the right one and opens nothing.
 */
async function worth(client: MatrixClient, key: Uint8Array<ArrayBuffer>): Promise<"works" | "incomplete" | "replaced" | "unknown"> {
  const { key: id } = await readOnServer<{ key: string }>(client, "m.secret_storage.default_key");
  const info = id ? await readOnServer<SecretStorageKeyDescription>(client, `m.secret_storage.key.${id}`) : {};
  if (!id || !("mac" in info)) return "unknown";
  if (!(await client.secretStorage.checkKey(key, info as SecretStorageKeyDescription))) return "replaced";
  const [sealed, backup] = await Promise.all([sealedUnder(client, id), backupOnServer(client)]);
  if (!backup) return "incomplete";
  for (const [i, it] of sealed.entries()) if (!it || !(await decrypt(it, key, SECRETS[i]!).catch(() => null))) return "incomplete";
  return "works";
}

/* ----- a new key nobody has saved yet ----- */

export async function forgetNewKey(userId: string): Promise<void> {
  useCryptoStore.setState({ newRecoveryKey: null });
  await secureStore.remove(newKeyName(userId));
}
/**
 * Shows it again after a restart, or finishes what a restart broke off. The key goes only when the server clearly has a newer
 * one. Throws when the server can't be asked.
 */
export async function showUnsavedKey(client: MatrixClient): Promise<void> {
  const encoded = await secureStore.get(newKeyName(client.getSafeUserId()));
  if (!encoded || making) return;
  const privateKey = decodeRecoveryKey(encoded) as Uint8Array<ArrayBuffer>;
  const is = await worth(client, privateKey);
  if (making || ended.has(client)) return;
  if (is === "works") tell(client, { newRecoveryKey: encoded });
  else if (is === "incomplete") await make(() => putOnServer(client, { privateKey, encodedPrivateKey: encoded }));
  else if (is === "replaced") {
    if (useCryptoStore.getState().newRecoveryKey === encoded) toast(tr`Another of your devices has made a newer recovery key. This one no longer works.`);
    await forgetNewKey(client.getSafeUserId());
  }
}

let making: Promise<unknown> | null = null;
/**
 * One key at a time, in the order they were asked for. Kite sets up a new account by itself, and that can take seconds. A
 * second key made meanwhile would replace the first on the screen, and make it useless for whoever has just written it down.
 */
function make<T>(job: () => Promise<T>): Promise<T> {
  const before = making;
  const mine = (async () => {
    await before?.catch(() => undefined);
    return job();
  })();
  making = mine;
  useCryptoStore.setState({ making: true });
  const done = () => {
    if (making !== mine) return;
    making = null;
    useCryptoStore.setState({ making: false });
  };
  mine.then(done, done);
  return mine;
}

/** Throws when the server can't be asked. */
async function readStatus(client: MatrixClient, crypto: CryptoApi): Promise<CryptoStatus> {
  const identity = await crypto.userHasCrossSigningKeys(client.getSafeUserId(), true);
  const backup = await backupOnServer(client);
  const readable = !backup || (await opens(client, backup));
  // Old accounts can have a backup without ever having had an identity. Setting one up as if they were new would delete it.
  if (!identity) return readable ? "setup" : "history";
  const device = await crypto.getDeviceVerificationStatus(client.getSafeUserId(), client.getDeviceId()!);
  if (!device?.crossSigningVerified) return "verify";
  if (!readable) return "history";
  // The SDK doesn't try again after a failed request.
  if (backup && !(await crypto.getActiveSessionBackupVersion())) await crypto.checkKeyBackupAndEnable();
  return (await crypto.getActiveSessionBackupVersion()) && ((await crypto.isSecretStorageReady()) || (await recoveryOnServer(client))) ? "ready" : "backup";
}

/**
 * Devices wait up to 10 seconds before they add a new message's key to the backup. A device that opens the backup
 * inside that gap finds nothing, and the SDK doesn't look again by itself.
 */
const LOOK_AGAIN_AFTER = [6_000, 13_000, 21_000, 45_000, 120_000];
function lookForMissingKeys(client: MatrixClient): void {
  const missing = client.getRooms().flatMap((r) => r.getLiveTimeline().getEvents()).filter((e) => e.isDecryptionFailure());
  // One lookup per key is enough: the SDK retries every message that was waiting for it.
  const byKey = new Map(missing.map((e) => [e.getWireContent().session_id as string, e]));
  for (const ev of [...byKey.values()].slice(-100)) void ev.attemptDecryption(client.getCrypto() as CryptoBackend, { isRetry: true }).catch(() => undefined);
}

/** Runs when someone's devices change, also from another device: signed in, signed out or verified. */
export function onDevicesChanged(client: MatrixClient, userId: string, cb: () => void): () => void {
  const devices = (users: string[]) => users.includes(userId) && cb();
  const trust = (user: string) => user === userId && cb();
  client.on(CryptoEvent.DevicesUpdated, devices);
  client.on(CryptoEvent.UserTrustStatusChanged, trust);
  return () => {
    client.off(CryptoEvent.DevicesUpdated, devices);
    client.off(CryptoEvent.UserTrustStatusChanged, trust);
  };
}

export function watchCrypto(client: MatrixClient): () => void {
  cachedKey = null;
  useCryptoStore.setState(NOTHING);
  let lookups: ReturnType<typeof setTimeout>[] = [];
  const onBackup = (enabled: boolean) => {
    refresh();
    if (enabled) lookAgain();
  };
  const lookAgain = () => {
    if (!lookups.length) lookups = LOOK_AGAIN_AFTER.map((ms) => setTimeout(() => lookForMissingKeys(client), ms));
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void refreshCryptoStatus(client), 300);
  };
  const onRequest = (request: VerificationRequest) => {
    if (request.initiatedByMe || !request.pending) return;
    // A device signing in replays requests from chat history. Give the rest of the sync a moment to arrive,
    // then skip any request that somebody, perhaps this user on another device, has already answered.
    const { roomId, transactionId } = request;
    if (!roomId || !transactionId) return useCryptoStore.setState({ request });
    setTimeout(() => {
      const answered = client.getRoom(roomId)?.getLiveTimeline().getEvents()
        .some((e) => (e.getWireContent()["m.relates_to"] ?? e.getContent()["m.relates_to"])?.event_id === transactionId);
      if (!answered && request.pending) useCryptoStore.setState({ request });
    }, 1200);
  };
  client.on(CryptoEvent.KeysChanged, refresh);
  client.on(CryptoEvent.UserTrustStatusChanged, refresh);
  client.on(CryptoEvent.KeyBackupStatus, onBackup);
  client.on(CryptoEvent.KeyBackupDecryptionKeyCached, refresh);
  client.on(CryptoEvent.VerificationRequestReceived, onRequest);
  // Encryption can be reset on the server's own page.
  const stopReturn = onReturn(refresh);

  let pause = ASK_AGAIN_MS;
  let showAgain: ReturnType<typeof setTimeout> | undefined;
  const showKey = (): void => {
    clearTimeout(showAgain);
    void showUnsavedKey(client).then(() => (pause = ASK_AGAIN_MS), (e: unknown) => {
      console.warn("Couldn't finish the new recovery key, trying again", e);
      if (!ended.has(client)) showAgain = setTimeout(showKey, pause);
      pause = Math.min(pause * 2, 600_000);
    });
  };
  showKey();
  // Another device can replace the key while this one still shows it.
  const onData = (ev: MatrixEvent) => void (ev.getType() === "m.secret_storage.default_key" && showKey());
  client.on(ClientEvent.AccountData, onData);

  void (async () => {
    const password = takeRecentPassword();
    let status = await refreshCryptoStatus(client);
    // The backup may have been opened before anyone listened for it, as after a QR sign-in.
    if (await client.getCrypto()?.getActiveSessionBackupVersion().catch(() => null)) lookAgain();
    // After a QR sign-in the other device's keys are already here, so this one can vouch for itself.
    const crypto = client.getCrypto()!;
    if (status === "verify" && (await crypto.getCrossSigningStatus()).privateKeysCachedLocally.selfSigningKey) {
      await crypto.crossSignDevice(client.getDeviceId()!).catch((e) => console.warn("Could not verify this device", e));
      await crypto.checkKeyBackupAndEnable();
      status = await refreshCryptoStatus(client);
    }
    // Brand-new accounts get encryption set up without being asked, the way Telegram "just works".
    if (status === "setup" && !ended.has(client)) await setUpEncryption(client, password).catch((e) => console.warn("Encryption setup postponed", e));
  })();

  return () => {
    ended.add(client);
    cachedKey = null;
    useCryptoStore.setState(NOTHING);
    client.off(ClientEvent.AccountData, onData);
    client.off(CryptoEvent.KeyBackupDecryptionKeyCached, refresh);
    clearTimeout(showAgain);
    clearTimeout(timer);
    clearTimeout(askAgain);
    stopReturn();
    lookups.forEach(clearTimeout);
    client.off(CryptoEvent.KeysChanged, refresh);
    client.off(CryptoEvent.UserTrustStatusChanged, refresh);
    client.off(CryptoEvent.KeyBackupStatus, onBackup);
    client.off(CryptoEvent.VerificationRequestReceived, onRequest);
  };
}

const CANT_OPEN = tr`Your account has a message backup that this device can't open. Enter your recovery key first, or make the new key on a device that shows your older messages.`;
const NO_IDENTITY = tr`This device doesn't have all of your account's keys. Enter your recovery key first, or make the new key on a device you've used for longer.`;
/** A new key would replace the old one without holding what it opened. */
async function mayReplace(client: MatrixClient): Promise<{ backup: KeyBackupInfo | null }> {
  const backup = await backupOnServer(client);
  // The SDK would delete it to make room for a new one, with every old message in it.
  if (backup && !(await opens(client, backup))) throw new Error(CANT_OPEN);
  // The SDK leaves out what it hasn't got, without a word.
  const { masterKey, selfSigningKey, userSigningKey } = (await client.getCrypto()!.getCrossSigningStatus()).privateKeysCachedLocally;
  if (!masterKey || !selfSigningKey || !userSigningKey) throw new Error(NO_IDENTITY);
  return { backup };
}
/** Whether this device has everything that a new recovery key has to open. */
export const canMakeKey = (client: MatrixClient): Promise<boolean> => mayReplace(client).then(() => true, (e: Error) => {
  if (e.message === CANT_OPEN || e.message === NO_IDENTITY) return false;
  throw e;
});

/** Creates the user's identity keys, server-side secret storage and a message key backup. */
export async function setUpEncryption(client: MatrixClient, password: string | null = null): Promise<void> {
  if (making) return void (await making);
  await make(async () => {
    const backup = await backupOnServer(client);
    if (backup && !(await opens(client, backup))) throw new Error(CANT_OPEN);
    await client.getCrypto()!.bootstrapCrossSigning({ authUploadDeviceSigningKeys: uiaCallback(client, password) });
    await newKey(client);
  });
}

/** Only if there still is none: a new key makes the one someone wrote down useless. */
export async function createMissingRecoveryKey(client: MatrixClient): Promise<void> {
  if (making) return void (await making);
  await make(async () => {
    if (useCryptoStore.getState().newRecoveryKey) return;
    // Straight from the server: a status from earlier may be from before another device made one.
    const status = await readStatus(client, client.getCrypto()!);
    tell(client, { status });
    if (status === "backup") await newKey(client);
    else if (status === "history") throw new Error(CANT_OPEN);
  });
}

/** Replaces the recovery key, and shows the new one. */
export const createRecoveryKey = (client: MatrixClient): Promise<void> => make(() => newKey(client));

async function newKey(client: MatrixClient): Promise<void> {
  await mayReplace(client);
  const key = await client.getCrypto()!.createRecoveryKeyFromPassphrase();
  // Before the server gets it: from then on it's the only one that works.
  await secureStore.set(newKeyName(client.getSafeUserId()), key.encodedPrivateKey!);
  await putOnServer(client, key);
}
/** Puts everything under this recovery key. Only shows it once the server has all of it and the key opens it. */
async function putOnServer(client: MatrixClient, key: GeneratedSecretStorageKey): Promise<void> {
  const crypto = client.getCrypto()!;
  const { backup } = await mayReplace(client);
  // The SDK stores the key to the backup it knows, so it has to know this one.
  await crypto.checkKeyBackupAndEnable();
  await crypto.bootstrapSecretStorage({ createSecretStorageKey: async () => key, setupNewSecretStorage: true, setupNewKeyBackup: !backup });
  await crypto.checkKeyBackupAndEnable();
  const is = await worth(client, key.privateKey as Uint8Array<ArrayBuffer>);
  if (is !== "works") throw new Error(tr`Your server hasn't stored the new recovery key completely. Kite will try again.`);
  tell(client, { newRecoveryKey: key.encodedPrivateKey! });
  await refreshCryptoStatus(client);
}

/* ----- before someone signs out ----- */

/** The SDK counts them, but doesn't tell. */
interface Inside {
  olmMachine: { roomKeyCounts(): Promise<{ total: number; backedUp: number }> };
  backupManager: { maybeUploadKey(): Promise<void> };
}
const UPLOAD_MS = 20_000;
/**
 * What would be lost with this device. New keys reach the backup with a delay of up to ten seconds, so this waits for them.
 * `left` is how many still haven't. Throws when the server can't be asked.
 */
export async function lostWithDevice(client: MatrixClient): Promise<{ recovery: boolean; left: number }> {
  const crypto = client.getCrypto()!;
  const backup = await backupOnServer(client);
  const recovery = !!backup && (await recoveryOnServer(client));
  const { olmMachine, backupManager } = crypto as unknown as Inside;
  const count = async () => {
    const { total, backedUp } = await olmMachine.roomKeyCounts();
    return total - backedUp;
  };
  let left = await count();
  if (!recovery || !(await crypto.getActiveSessionBackupVersion())) return { recovery, left };
  void backupManager.maybeUploadKey().catch(() => undefined);
  for (const until = Date.now() + UPLOAD_MS; left > 0 && Date.now() < until; left = await count()) await new Promise((r) => setTimeout(r, 700));
  return { recovery, left };
}

/** Trusts this device using the recovery key or passphrase, then restores message history. */
export async function recoverWithKey(client: MatrixClient, input: string): Promise<{ restored: number; total: number }> {
  const entry = await client.secretStorage.getKey();
  if (!entry) throw new Error(tr`This account has no recovery key. Verify with another device instead.`);
  const [keyId, info] = entry;
  let key: Uint8Array<ArrayBuffer> | null = null;
  try {
    key = decodeRecoveryKey(input.trim()) as Uint8Array<ArrayBuffer>;
  } catch {
    if (info.passphrase) {
      key = (await deriveRecoveryKeyFromPassphrase(input, info.passphrase.salt, info.passphrase.iterations)) as Uint8Array<ArrayBuffer>;
    }
  }
  if (!key || !(await client.secretStorage.checkKey(key, info))) throw new Error(tr`That recovery key is not correct`);
  cachedKey = { keyId, key };

  const crypto = client.getCrypto()!;
  try {
    const stored = await Promise.all(SECRETS.map((name) => client.secretStorage.isStored(name as "m.megolm_backup.v1")));
    // Without the stored keys the SDK would make a new identity, and replace the one there is.
    if (stored.slice(0, 3).every((under) => under?.[keyId])) {
      await crypto.bootstrapCrossSigning({});
      await crypto.crossSignDevice(client.getDeviceId()!);
    } else if (!stored[3]?.[keyId]) throw new Error(tr`This recovery key is right, but nothing is stored under it. Verify with another device instead.`);
    const backup = await backupOnServer(client);
    if (!backup) return { restored: 0, total: 0 };
    if (!(await opens(client, backup))) await crypto.loadSessionBackupPrivateKeyFromSecretStorage();
    if (!(await opens(client, backup))) throw new Error(tr`Your recovery key is right, but it doesn't open the newest message backup. Make a new recovery key on a device that shows your older messages.`);
    await crypto.checkKeyBackupAndEnable();
    const { imported, total } = await crypto.restoreKeyBackup();
    return { restored: imported, total };
  } finally {
    await refreshCryptoStatus(client);
  }
}

/** Last resort: new identity, new backup. Old encrypted history that isn't on this device is lost. */
export const resetEncryption = (client: MatrixClient): Promise<void> => make(async () => {
  cachedKey = null;
  await client.getCrypto()!.resetEncryption(uiaCallback(client, null));
  await newKey(client);
});

export async function startSelfVerification(client: MatrixClient): Promise<void> {
  useCryptoStore.setState({ request: await client.getCrypto()!.requestOwnUserVerification() });
}
export async function startDeviceVerification(client: MatrixClient, deviceId: string): Promise<void> {
  useCryptoStore.setState({ request: await client.getCrypto()!.requestDeviceVerification(client.getSafeUserId(), deviceId) });
}
export async function startUserVerification(client: MatrixClient, userId: string, roomId: string): Promise<void> {
  useCryptoStore.setState({ request: await client.getCrypto()!.requestVerificationDM(userId, roomId) });
}
