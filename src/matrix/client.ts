import { tr } from "@/i18n";
import { mendStates, neverInTheClear, readyToEncrypt } from "./sdkFixes";
import { groupOf, stayOpenFor } from "@/lock";
import { clearMediaCache } from "./media";
import { forgetPushText } from "./pushText";
import {
  ClientEvent,
  createClient,
  HttpApiEvent,
  IndexedDBStore,
  PendingEventOrdering,
  SyncState,
  type MatrixClient,
} from "matrix-js-sdk";
import { create } from "zustand";
import { forgetHistory, hearNews } from "./offline";
import { onlyUnsent } from "./unsent";
import { forgetSearch } from "./searchIndex";
import { forgetThreads } from "./threadStore";
import { cryptoCallbacks } from "./crypto";
import { fetchWithLivePolls, revivePolls, whenInDoubt } from "./poll";
import { saveAside, secondTry, watchHealth } from "./recover";
import { caughtUp, keep, note, onBeat, shownFor, stageNow } from "./rounds";
import { activeAccount, base64ToBytes, cryptoPrefix, forgetAccount, listAccounts, loadSecrets, moveLeft, pendingStorage, storeName, takeSecretsBundle, updateAccount, updateTokens, type Account, type Left } from "./session";

/** Whether the server has said what's new since Kite came to the front, and it's all on screen. */
export { caughtUp };
const PATIENCE_MS = 15_000;
/**
 * Whether what's on screen can be taken as the newest there is. Right after coming back it can't: a receipt for the last
 * message that's here would make some servers forget everything that came after it. Without a network there's nothing to wait for.
 */
export const upToDate = () => caughtUp() || useClientStore.getState().connection === "offline" || shownFor() > PATIENCE_MS;

/** Runs something once that's so, whatever is on screen by then. */
export function onceUpToDate(f: () => void): void {
  if (upToDate()) f();
  else setTimeout(() => onceUpToDate(f), 500);
}

/** Without news for this long after coming back, or for this long on one answer, it says so. Shorter would only flicker. */
const QUIET_MS = 1500;
const BUSY_MS = 5000;
/**
 * What the titles say. The SDK calls itself "syncing" until something fails, so an answer that never gets done looks the same as
 * having no news. Only rounds that end count as being up to date.
 */
function connectionNow(sync: SyncState | null, inDoubt: boolean): Connection | null {
  if (sync === SyncState.Reconnecting || sync === SyncState.Error) return "offline";
  if (sync === SyncState.Catchup) return "updating";
  if (sync !== SyncState.Syncing && sync !== SyncState.Prepared) return "connecting";
  if (inDoubt) return "updating";
  const { stage, for: ms } = stageNow();
  if (stage !== "asking" && ms > BUSY_MS) return "updating";
  if (caughtUp()) return "online";
  return shownFor() > QUIET_MS ? "updating" : useClientStore.getState().connection === "connecting" ? "online" : null;
}

export type Phase = "loading" | "signedOut" | "locked" | "starting" | "ready" | "error";
export type Connection = "connecting" | "updating" | "online" | "offline";

interface ClientState {
  phase: Phase;
  client: MatrixClient | null;
  connection: Connection;
  error: string | null;
  /** True when the server ended the session, so the sign-in screen can explain itself. */
  signedOutByServer: boolean;
}
export const useClientStore = create<ClientState>(() => ({
  phase: "loading",
  client: null,
  connection: "connecting",
  error: null,
  signedOutByServer: false,
}));

/** For code that only runs while signed in. */
export function getClient(): MatrixClient {
  const { client } = useClientStore.getState();
  if (!client) throw new Error(tr`Not signed in`);
  return client;
}
export function useClient(): MatrixClient {
  const client = useClientStore((s) => s.client);
  if (!client) throw new Error(tr`Not signed in`);
  return client;
}

/**
 * Two tabs sharing one encryption database corrupt each other's ratchets,
 * so only the tab holding this lock may run the client.
 */
let releaseTab: () => void = () => undefined;
async function acquireTabLock(userId: string, steal: boolean, onLost: () => void): Promise<boolean> {
  if (!navigator.locks) return true;
  return new Promise((resolve) => {
    navigator.locks
      .request(`kite.${userId}`, steal ? { steal: true } : { ifAvailable: true }, (lock) => {
        resolve(!!lock);
        return lock ? new Promise<void>((release) => (releaseTab = release)) : undefined;
      })
      .catch(() => {
        // Another tab took over.
        onLost();
        useClientStore.setState({ phase: "locked", client: null });
      });
  });
}

export async function startSession(known: Account, opts: { takeOver?: boolean } = {}): Promise<void> {
  const secrets = await loadSecrets(known.userId);
  const account = { ...known, ...secrets?.of };
  if (account.deviceId !== known.deviceId) updateAccount(account.userId, { ...secrets!.of });
  if (!secrets) {
    await Promise.all([forgetThreads, forgetHistory, forgetSearch].map((forget) => forget(account.userId).catch(() => undefined)));
    await forgetAccount(account.userId);
    useClientStore.setState({ phase: "signedOut" });
    return;
  }
  // The other tab may come while this one is still opening its databases.
  let lost = false;
  let running: MatrixClient | null = null;
  if (!(await acquireTabLock(account.userId, !!opts.takeOver, () => ((lost = true), running?.stopClient())))) {
    useClientStore.setState({ phase: "locked" });
    return;
  }
  useClientStore.setState({ phase: "starting", error: null, connection: "connecting" });

  const store = new IndexedDBStore({
    indexedDB: window.indexedDB,
    localStorage: pendingStorage(account.userId),
    dbName: storeName(account),
    workerFactory: () => new Worker(new URL("./store.worker.ts", import.meta.url), { type: "module" }),
  });
  secondTry(store);
  saveAside(store);
  const unsent = store.getPendingEvents.bind(store);
  store.getPendingEvents = async (roomId) => onlyUnsent(await unsent(roomId));
  const client = createClient({
    baseUrl: account.baseUrl,
    accessToken: secrets.accessToken,
    refreshToken: secrets.refreshToken,
    userId: account.userId,
    deviceId: account.deviceId,
    oauthClientId: account.oauthClientId,
    // The SDK goes on with what is in here afterwards.
    onTokenRefresh: async (t) => void (t.refreshToken = await updateTokens(account.userId, { accessToken: t.accessToken, refreshToken: t.refreshToken })),
    store,
    timelineSupport: true,
    cryptoCallbacks,
    fallbackICEServerAllowed: false,
    unstableMSC1763Retention: true,
    localTimeoutMs: 60_000,
    fetchFn: fetchWithLivePolls,
  });

  running = client;
  await store.startup();
  hearNews(client);
  if (lost) return;
  await client.initRustCrypto({ cryptoDatabasePrefix: cryptoPrefix(account), storageKey: base64ToBytes(secrets.storageKey) });
  if (lost) return client.stopClient();
  readyToEncrypt(client);
  neverInTheClear(client);
  const bundle = takeSecretsBundle(account.userId);
  if (bundle) await client.getCrypto()!.importSecretsBundle!(bundle).catch((e) => console.warn("Could not import encryption secrets", e));

  const stopWatching = watchHealth(client, store);
  // The SDK only finds out about a dead connection after minutes. Until the server answers, the list isn't up to date.
  let sync: SyncState | null = null;
  let inDoubt = false;
  const show = () => {
    const connection = connectionNow(sync, inDoubt);
    if (connection && useClientStore.getState().connection !== connection) useClientStore.setState({ connection });
  };
  whenInDoubt(() => ((inDoubt = true), show()));
  const offBeat = onBeat(show);
  client.on(ClientEvent.SyncUnexpectedError, (e) => (note(`skipped: ${e.name}`, 0), keep()));
  client.on(ClientEvent.Sync, (state) => state === SyncState.Stopped && (stopWatching(), offBeat()));
  // With a sign-in page, a renewal that went wrong looks just like a device that was removed. Then the keys stay.
  client.on(HttpApiEvent.SessionLoggedOut, (e) => void onServerLogout(account, client, e.data?.soft_logout === true || !!account.oauthClientId));
  client.on(ClientEvent.Sync, (state) => {
    sync = state;
    inDoubt = false;
    show();
    if (state === SyncState.Prepared && useClientStore.getState().phase === "starting") {
      useClientStore.setState({ phase: "ready", client });
    }
    if (state === SyncState.Syncing) void mendStates(client);
    if (state === SyncState.Error && useClientStore.getState().phase === "starting") {
      useClientStore.setState({ error: tr`Can't reach the server. Retrying…` });
    }
  });

  if (lost) return client.stopClient();
  await client.startClient({
    initialSyncLimit: 20,
    lazyLoadMembers: true,
    threadSupport: true,
    pendingEventOrdering: PendingEventOrdering.Detached,
    clientWellKnownPollPeriod: 2 * 60 * 60,
  });
  void moveLeft(account.userId, (left, prefix) => takeKeys(account, left, prefix, client)).catch((e) => console.warn("Will take over the older device's keys on the next start", e));
  const profile = await client.getProfileInfo(account.userId).catch(() => null);
  if (profile) updateAccount(account.userId, { displayName: profile.displayname, avatarMxc: profile.avatar_url });
}

/** Message keys of a device that this account had here before. Some may never have reached the backup. */
async function takeKeys(account: Account, { deviceId, storageKey }: Left, cryptoDatabasePrefix: string, client: MatrixClient): Promise<void> {
  const older = createClient({ baseUrl: account.baseUrl, userId: account.userId, deviceId, fetchFn: () => Promise.reject(new TypeError("This device is gone")) });
  try {
    await older.initRustCrypto({ cryptoDatabasePrefix, storageKey: base64ToBytes(storageKey) });
    await client.getCrypto()!.importRoomKeysAsJson(await older.getCrypto()!.exportRoomKeysAsJson());
  } finally {
    older.stopClient();
  }
}

async function wipe(account: Account, client: MatrixClient, keepNewKey = false): Promise<void> {
  client.stopClient();
  await client.clearStores({ cryptoDatabasePrefix: cryptoPrefix(account) }).catch((e) => console.warn("Could not clear local data", e));
  await forgetPushText().catch(() => undefined);
  // It doesn't say whose pictures it has. Those of other accounts load again.
  await clearMediaCache().catch(() => undefined);
  await forgetThreads(account.userId).catch(() => undefined);
  await forgetHistory(account.userId).catch(() => undefined);
  await forgetSearch(account.userId).catch(() => undefined);
  await forgetAccount(account.userId, keepNewKey);
}

/**
 * A soft logout means that the server wants to see the person again, for example because a renewed token got lost on the way.
 * The device stays the same, and so do its keys: some may not be in the backup yet.
 */
/** Someone is signing out here. That the server then says so, too, is no news. */
let leaving = false;
async function onServerLogout(account: Account, client: MatrixClient, soft: boolean): Promise<void> {
  if (leaving || useClientStore.getState().phase === "signedOut") return;
  if (soft) {
    client.stopClient();
    updateAccount(account.userId, { ended: true });
  } else await wipe(account, client, true);
  releaseTab();
  useClientStore.setState({ phase: "signedOut", client: null, signedOutByServer: true });
}

/** `first` is what has to work out before, such as deleting the account on the server. */
export async function signOut(first?: () => Promise<unknown>): Promise<void> {
  const client = getClient();
  // Another tab may have switched to another account meanwhile. This one is about the account it shows.
  const account = listAccounts().find((a) => a.userId === client.getUserId());
  if (!account) throw new Error(tr`This account is no longer on this device`);
  leaving = true;
  try {
    await first?.();
  } catch (e) {
    leaving = false;
    throw e;
  }
  // Local data goes even when the server can't be reached; the user asked to leave this device.
  await client.logout(true).catch((e) => console.warn("Server logout failed", e));
  const from = groupOf(account.userId);
  await wipe(account, client);
  stayOpenFor(activeAccount()?.userId, from);
  location.reload();
}

/** Forces an immediate reconnect, for example when the app returns to the foreground. */
export function pokeSync(): void {
  useClientStore.getState().client?.retryImmediately();
  revivePolls();
}
