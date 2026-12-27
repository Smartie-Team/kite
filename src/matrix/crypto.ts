import { ClientPrefix, Method, type MatrixClient, type MatrixError } from "matrix-js-sdk";
import {
  CryptoEvent,
  decodeRecoveryKey,
  deriveRecoveryKeyFromPassphrase,
  type CryptoApi,
  type CryptoCallbacks,
  type GeneratedSecretStorageKey,
  type VerificationRequest,
} from "matrix-js-sdk/lib/crypto-api";
import type { UIAuthCallback } from "matrix-js-sdk";
import type { CryptoBackend } from "matrix-js-sdk/lib/common-crypto/CryptoBackend";
import { create } from "zustand";
import { takeRecentPassword } from "./auth";
import { onReturn } from "@/platform";
import { requestPassword } from "./uia";

/**
 * unknown: still checking.
 * setup: the account has never had encryption identity keys.
 * verify: another device holds the keys and this one is not trusted yet.
 * backup: trusted, but there is no recovery key, so signing out everywhere loses history.
 */
export type CryptoStatus = "unknown" | "setup" | "verify" | "backup" | "ready";

interface CryptoState {
  status: CryptoStatus;
  /** A freshly generated recovery key the user has not confirmed saving. */
  newRecoveryKey: string | null;
  request: VerificationRequest | null;
}
export const useCryptoStore = create<CryptoState>(() => ({ status: "unknown", newRecoveryKey: null, request: null }));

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
        throw new Error("Your server needs you to approve this on its account page first.");
      }
      const password = knownPassword ?? (await requestPassword("Confirm your password to set up encryption"));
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
    useCryptoStore.setState({ status });
    return status;
  } catch (e) {
    // Without an answer nobody knows. Guessing "no backup" would talk people into replacing a key that works.
    console.warn("Couldn't check encryption, asking again soon", e);
    askAgain = setTimeout(() => void refreshCryptoStatus(client), ASK_AGAIN_MS);
    return useCryptoStore.getState().status;
  }
}
let askAgain: ReturnType<typeof setTimeout> | undefined;
const ASK_AGAIN_MS = 8000;

async function backupOnServer(client: MatrixClient): Promise<boolean> {
  try {
    await client.http.authedRequest(Method.Get, "/room_keys/version", undefined, undefined, { prefix: ClientPrefix.V3 });
    return true;
  } catch (e) {
    if ((e as MatrixError).errcode === "M_NOT_FOUND") return false;
    throw e;
  }
}

/**
 * Whether the server holds everything a recovery key opens. After a restart the SDK answers from what was saved on the
 * device, which can be older than the key. Believing it would offer a new key and make the one someone wrote down useless.
 */
async function recoveryOnServer(client: MatrixClient): Promise<boolean> {
  const read = async (type: string): Promise<{ key?: string; encrypted?: Record<string, unknown> }> => {
    try {
      return await client.http.authedRequest(Method.Get, `/user/${encodeURIComponent(client.getSafeUserId())}/account_data/${type}`, undefined, undefined, { prefix: ClientPrefix.V3 });
    } catch (e) {
      if ((e as MatrixError).errcode === "M_NOT_FOUND") return {};
      throw e;
    }
  };
  const { key } = await read("m.secret_storage.default_key");
  if (!key) return false;
  const secrets = await Promise.all(["m.cross_signing.master", "m.cross_signing.self_signing", "m.cross_signing.user_signing", "m.megolm_backup.v1"].map(read));
  return secrets.every((s) => !!s.encrypted?.[key]);
}

/** Throws when the server can't be asked. */
async function readStatus(client: MatrixClient, crypto: CryptoApi): Promise<CryptoStatus> {
  if (!(await crypto.userHasCrossSigningKeys(client.getSafeUserId(), true))) return "setup";
  const device = await crypto.getDeviceVerificationStatus(client.getSafeUserId(), client.getDeviceId()!);
  if (!device?.crossSigningVerified) return "verify";
  let backup = await crypto.getActiveSessionBackupVersion();
  // The SDK says "no backup" when its request failed as well, and doesn't try again.
  if (!backup && (await backupOnServer(client))) {
    await crypto.checkKeyBackupAndEnable();
    backup = await crypto.getActiveSessionBackupVersion();
  }
  return backup && ((await crypto.isSecretStorageReady()) || (await recoveryOnServer(client))) ? "ready" : "backup";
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
  client.on(CryptoEvent.VerificationRequestReceived, onRequest);
  // Encryption can be reset on the server's own page.
  const stopReturn = onReturn(refresh);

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
    if (status === "setup") await setUpEncryption(client, password).catch((e) => console.warn("Encryption setup postponed", e));
  })();

  return () => {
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

/** Creates the user's identity keys, server-side secret storage and a message key backup. */
export async function setUpEncryption(client: MatrixClient, password: string | null = null, passphrase?: string): Promise<void> {
  const crypto = client.getCrypto()!;
  await crypto.bootstrapCrossSigning({ authUploadDeviceSigningKeys: uiaCallback(client, password) });
  await createRecoveryKey(client, passphrase, true);
}

/** Only if there still is none: a new key makes the one someone wrote down useless. */
export async function createMissingRecoveryKey(client: MatrixClient): Promise<void> {
  if ((await refreshCryptoStatus(client)) === "backup") await createRecoveryKey(client);
}

/** False when the server has a backup of message keys that this device hasn't got the key to. */
export async function opensBackup(client: MatrixClient): Promise<boolean> {
  const crypto = client.getCrypto()!;
  return !(await backupOnServer(client)) || !!(await crypto.getSessionBackupPrivateKey());
}

/**
 * Generates a new recovery key, replacing any previous one. A backup that this device can't open would be deleted along the
 * way, with every old message in it, so that takes `startOver`.
 */
export async function createRecoveryKey(client: MatrixClient, passphrase?: string, startOver = false): Promise<string> {
  const crypto = client.getCrypto()!;
  if (!startOver && !(await opensBackup(client))) throw new Error("This device can't open your message backup yet. Enter your recovery key first, or make the new key on a device that shows your older messages.");
  const generated: GeneratedSecretStorageKey = await crypto.createRecoveryKeyFromPassphrase(passphrase || undefined);
  const hasBackup = !!(await crypto.getKeyBackupInfo());
  await crypto.bootstrapSecretStorage({
    createSecretStorageKey: async () => generated,
    setupNewSecretStorage: true,
    // A new backup version is only needed if we can't read the current one.
    setupNewKeyBackup: !hasBackup || !(await crypto.getSessionBackupPrivateKey()),
  });
  await crypto.checkKeyBackupAndEnable();
  useCryptoStore.setState({ newRecoveryKey: generated.encodedPrivateKey ?? null });
  await refreshCryptoStatus(client);
  return generated.encodedPrivateKey ?? "";
}

/** Trusts this device using the recovery key or passphrase, then restores message history. */
export async function recoverWithKey(client: MatrixClient, input: string): Promise<{ restored: number }> {
  const entry = await client.secretStorage.getKey();
  if (!entry) throw new Error("This account has no recovery key. Verify with another device instead.");
  const [keyId, info] = entry;
  let key: Uint8Array<ArrayBuffer> | null = null;
  try {
    key = decodeRecoveryKey(input.trim()) as Uint8Array<ArrayBuffer>;
  } catch {
    if (info.passphrase) {
      key = (await deriveRecoveryKeyFromPassphrase(input, info.passphrase.salt, info.passphrase.iterations)) as Uint8Array<ArrayBuffer>;
    }
  }
  if (!key || !(await client.secretStorage.checkKey(key, info))) throw new Error("That recovery key is not correct");
  cachedKey = { keyId, key };

  const crypto = client.getCrypto()!;
  await crypto.bootstrapCrossSigning({});
  await crypto.crossSignDevice(client.getDeviceId()!);
  let restored = 0;
  if (await crypto.getKeyBackupInfo()) {
    await crypto.loadSessionBackupPrivateKeyFromSecretStorage();
    await crypto.checkKeyBackupAndEnable();
    restored = (await crypto.restoreKeyBackup()).imported;
  }
  await refreshCryptoStatus(client);
  return { restored };
}

/** Last resort: new identity, new backup. Old encrypted history that isn't on this device is lost. */
export async function resetEncryption(client: MatrixClient): Promise<void> {
  const crypto = client.getCrypto()!;
  cachedKey = null;
  await crypto.resetEncryption(uiaCallback(client, null));
  await createRecoveryKey(client, undefined, true);
}

export async function startSelfVerification(client: MatrixClient): Promise<void> {
  useCryptoStore.setState({ request: await client.getCrypto()!.requestOwnUserVerification() });
}
export async function startDeviceVerification(client: MatrixClient, deviceId: string): Promise<void> {
  useCryptoStore.setState({ request: await client.getCrypto()!.requestDeviceVerification(client.getSafeUserId(), deviceId) });
}
export async function startUserVerification(client: MatrixClient, userId: string, roomId: string): Promise<void> {
  useCryptoStore.setState({ request: await client.getCrypto()!.requestVerificationDM(userId, roomId) });
}
