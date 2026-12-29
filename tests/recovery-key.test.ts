import type { MatrixClient } from "matrix-js-sdk";
import { encodeRecoveryKey } from "matrix-js-sdk/lib/crypto-api";
import { ServerSideSecretStorageImpl, type SecretStorageKeyDescription } from "matrix-js-sdk/lib/secret-storage";
import encrypt from "matrix-js-sdk/lib/utils/encryptAESSecretStorageItem";
import { beforeEach, expect, test, vi } from "vitest";
import { canMakeKey, createMissingRecoveryKey, createRecoveryKey, lostWithDevice, recoverWithKey, setUpEncryption, showUnsavedKey, useCryptoStore } from "@/matrix/crypto";
import { secureStore } from "@/platform";

const ME = "@a:x";
const NAMES = ["m.cross_signing.master", "m.cross_signing.self_signing", "m.cross_signing.user_signing", "m.megolm_backup.v1"];
type Key = Uint8Array<ArrayBuffer>;
const ALL = { masterKey: true, selfSigningKey: true, userSigningKey: true };

/**
 * A server that forgets nothing, and an SDK that does what matrix-js-sdk 45.4 does: it stores the secrets one by one, leaves out
 * what it hasn't got, and deletes the backup on the server when it's told to make a new one.
 */
function account() {
  const data: Record<string, Record<string, unknown>> = {};
  const server = { data, backup: null as string | null, deleted: [] as string[], offline: false, /** Writes until Kite is closed. */ writes: Infinity };
  const device = { identity: false, opens: null as string | null, cached: { ...ALL }, reset: 0 };
  const slow = <T>(v?: T) => new Promise<T>((r) => setTimeout(() => r(v as T), 1));
  const write = async (type: string, content: Record<string, unknown>) => {
    if (server.writes-- <= 0) throw new Error("The page is gone");
    data[type] = content;
    await slow();
  };
  const adapter = { getAccountDataFromServer: async (t: string) => data[t] ?? null } as never;
  const secretStorage = new ServerSideSecretStorageImpl(adapter, {});
  let made = 0;
  const crypto = {
    userHasCrossSigningKeys: () => slow(device.identity),
    getDeviceVerificationStatus: () => slow({ crossSigningVerified: true }),
    bootstrapCrossSigning: async () => void ((device.identity = true), device.reset++, await slow()),
    crossSignDevice: () => slow(),
    getCrossSigningStatus: () => slow({ privateKeysCachedLocally: device.cached }),
    createRecoveryKeyFromPassphrase: async () => {
      const privateKey = globalThis.crypto.getRandomValues(new Uint8Array(32));
      made++;
      return slow({ privateKey, encodedPrivateKey: encodeRecoveryKey(privateKey)! });
    },
    isKeyBackupTrusted: () => slow({ matchesDecryptionKey: device.opens === server.backup, trusted: true }),
    getActiveSessionBackupVersion: () => slow(server.backup && device.opens === server.backup ? server.backup : null),
    checkKeyBackupAndEnable: () => slow(),
    isSecretStorageReady: () => slow(false),
    loadSessionBackupPrivateKeyFromSecretStorage: async () => void (device.opens = data["m.megolm_backup.v1"]!.of as string),
    restoreKeyBackup: () => slow({ imported: 3, total: 4 }),
    bootstrapSecretStorage: async (o: { createSecretStorageKey: () => Promise<{ privateKey: Key }>; setupNewKeyBackup: boolean }) => {
      const { privateKey } = await o.createSecretStorageKey();
      const id = `id${Math.random()}`;
      const { iv, mac } = await encrypt("\0".repeat(32), privateKey, "");
      await write(`m.secret_storage.key.${id}`, { algorithm: "m.secret_storage.v1.aes-hmac-sha2", iv, mac } satisfies Partial<SecretStorageKeyDescription>);
      await write("m.secret_storage.default_key", { key: id });
      if (Object.values(device.cached).every(Boolean)) for (const n of NAMES.slice(0, 3)) await write(n, { encrypted: { [id]: await encrypt("secret", privateKey, n) } });
      if (o.setupNewKeyBackup) {
        if (server.backup) server.deleted.push(server.backup);
        device.opens = server.backup = `backup ${Math.random()}`;
      }
      if (device.opens === server.backup) await write(NAMES[3]!, { of: server.backup, encrypted: { [id]: await encrypt("backup", privateKey, NAMES[3]!) } });
    },
    olmMachine: { roomKeyCounts: vi.fn(async () => ({ total: 5, backedUp: 5 })) },
    backupManager: { maybeUploadKey: async () => undefined },
  };
  const authedRequest = async (_: string, path: string) => {
    await slow();
    if (server.offline) throw new TypeError("offline");
    const found = path === "/room_keys/version" ? server.backup && { version: server.backup } : data[decodeURIComponent(path.split("/account_data/")[1]!)];
    if (!found) throw Object.assign(new Error("Not found"), { errcode: "M_NOT_FOUND" });
    return found;
  };
  const client = { getCrypto: () => crypto, secretStorage, getSafeUserId: () => ME, getDeviceId: () => "D", http: { authedRequest } } as unknown as MatrixClient;
  return { client, server, device, crypto, made: () => made };
}
const shown = () => useCryptoStore.getState().newRecoveryKey;
const kept = () => secureStore.get(`kite.newKey.${ME}`);
beforeEach(() => {
  localStorage.clear();
  useCryptoStore.setState({ status: "unknown", newRecoveryKey: null, making: false, request: null });
});

test("setting up twice at the same time makes one key", async () => {
  const { client, made } = account();
  await Promise.all([setUpEncryption(client), setUpEncryption(client), setUpEncryption(client)]);
  expect([made(), shown() === (await kept()), useCryptoStore.getState()]).toMatchObject([1, true, { making: false, status: "ready" }]);
});
test("replacing the key waits for the first one, and two replacements for each other", async () => {
  const { client, made, server } = account();
  await Promise.all([setUpEncryption(client), createRecoveryKey(client), createRecoveryKey(client)]);
  expect(made()).toBe(3);
  expect(shown()).toBe(await kept());
  await showUnsavedKey(client);
  expect(shown()).toBe(await kept());
  expect(server.deleted).toEqual([]);
});
test("someone who gives up can start again", async () => {
  const { client, made, crypto } = account();
  const works = crypto.bootstrapCrossSigning;
  crypto.bootstrapCrossSigning = () => Promise.reject(new Error("Cancelled"));
  await expect(setUpEncryption(client)).rejects.toThrow("Cancelled");
  crypto.bootstrapCrossSigning = works;
  await setUpEncryption(client);
  expect(made()).toBe(1);
});

test("an account without an identity keeps a backup that this device can't open", async () => {
  const { client, server, made } = account();
  server.backup = "old";
  await expect(setUpEncryption(client)).rejects.toThrow("backup that this device can't open");
  expect([server.deleted, server.backup, made()]).toEqual([[], "old", 0]);
});
test("no new key with the key to an older backup, without the identity, or without an answer", async () => {
  const { client, server, device, made } = account();
  await setUpEncryption(client);
  const works = JSON.stringify(server.data);
  server.backup = "newer, from another device";
  await expect(createRecoveryKey(client)).rejects.toThrow("can't open");
  expect(await canMakeKey(client)).toBe(false);
  device.opens = server.backup;
  device.cached = { ...ALL, masterKey: false };
  await expect(createRecoveryKey(client)).rejects.toThrow("doesn't have all");
  device.cached = { ...ALL };
  server.offline = true;
  await expect(createRecoveryKey(client)).rejects.toThrow("offline");
  await expect(canMakeKey(client)).rejects.toThrow("offline");
  expect([JSON.stringify(server.data) === works, server.deleted, made()]).toEqual([true, [], 1]);
});

test("closing Kite at any moment never shows a key that opens nothing", async () => {
  for (let writes = 0; writes <= 6; writes++) {
    localStorage.clear();
    useCryptoStore.setState({ newRecoveryKey: null });
    const { client, server } = account();
    server.writes = writes;
    await setUpEncryption(client).catch(() => undefined);
    expect(shown() === null, `after ${writes} writes`).toBe(writes < 6);
    // The next start.
    useCryptoStore.setState({ newRecoveryKey: null });
    server.writes = Infinity;
    await showUnsavedKey(client);
    if (writes < 2) await createMissingRecoveryKey(client); // The server has never heard of the first one.
    const key = shown()!;
    expect(key, `after ${writes} writes`).toBe(await kept());
    expect(await recoverWithKey(client, key)).toEqual({ restored: 3, total: 4 });
  }
});

test("a key goes only when the server clearly has a newer one", async () => {
  const { client, server } = account();
  await setUpEncryption(client);
  const mine = shown();
  const { "m.secret_storage.default_key": pointer } = server.data;
  delete server.data["m.secret_storage.default_key"];
  await showUnsavedKey(client);
  expect(await kept()).toBe(mine);
  server.data["m.secret_storage.default_key"] = pointer!;
  // Another device replaces it.
  localStorage.removeItem(`kite.newKey.${ME}`);
  await createRecoveryKey(client);
  await secureStore.set(`kite.newKey.${ME}`, mine!);
  useCryptoStore.setState({ newRecoveryKey: mine });
  await showUnsavedKey(client);
  expect([shown(), await kept()]).toEqual([null, null]);
});

test("a recovery key never makes a new identity", async () => {
  const { client, server, device } = account();
  await setUpEncryption(client);
  const key = shown()!;
  delete server.data["m.cross_signing.master"];
  device.reset = 0;
  await recoverWithKey(client, key);
  expect(device.reset).toBe(0);
  server.offline = true;
  await expect(recoverWithKey(client, key)).rejects.toThrow("offline");
});

test("signing out waits for keys that are on their way to the backup, and knows when nothing can be recovered", async () => {
  const { client, server, crypto } = account();
  await setUpEncryption(client);
  crypto.olmMachine.roomKeyCounts.mockResolvedValueOnce({ total: 5, backedUp: 3 });
  expect(await lostWithDevice(client)).toEqual({ recovery: true, left: 0 });
  delete server.data["m.megolm_backup.v1"];
  expect(await lostWithDevice(client)).toMatchObject({ recovery: false });
  server.offline = true;
  await expect(lostWithDevice(client)).rejects.toThrow();
});
