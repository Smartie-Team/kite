import { mendStates, neverInTheClear, readyToEncrypt } from "./sdkFixes";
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
import { forgetHistory } from "./offline";
import { onlyUnsent } from "./unsent";
import { forgetThreads } from "./threadStore";
import { cryptoCallbacks } from "./crypto";
import { fetchWithLivePolls, revivePolls, whenInDoubt } from "./poll";
import { secondTry, watchHealth } from "./recover";
import { base64ToBytes, cryptoPrefix, forgetAccount, loadSecrets, pendingStorage, storeName, takeSecretsBundle, updateAccount, updateTokens, type Account } from "./session";

/** When Kite last came to the front, and when the server last said what's new. */
let shownAt = Date.now();
let heardAt = 0;
document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && (shownAt = Date.now()));
/** Whether the server has answered since Kite came to the front. */
export const caughtUp = () => heardAt >= shownAt;
const PATIENCE_MS = 15_000;
/**
 * Whether what's on screen can be taken as the newest there is. Right after coming back it can't: a receipt for the last
 * message that's here would make some servers forget everything that came after it. Without a network there's nothing to wait for.
 */
export const upToDate = () => caughtUp() || useClientStore.getState().connection === "offline" || Date.now() - shownAt > PATIENCE_MS;

/** Runs something once that's so, whatever is on screen by then. */
export function onceUpToDate(f: () => void): void {
  if (upToDate()) f();
  else setTimeout(() => onceUpToDate(f), 500);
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
  if (!client) throw new Error("Not signed in");
  return client;
}
export function useClient(): MatrixClient {
  const client = useClientStore((s) => s.client);
  if (!client) throw new Error("Not signed in");
  return client;
}

/**
 * Two tabs sharing one encryption database corrupt each other's ratchets,
 * so only the tab holding this lock may run the client.
 */
let releaseTab: () => void = () => undefined;
async function acquireTabLock(userId: string, steal: boolean): Promise<boolean> {
  if (!navigator.locks) return true;
  return new Promise((resolve) => {
    navigator.locks
      .request(`kite.${userId}`, steal ? { steal: true } : { ifAvailable: true }, (lock) => {
        resolve(!!lock);
        return lock ? new Promise<void>((release) => (releaseTab = release)) : undefined;
      })
      .catch(() => {
        // Another tab took over.
        useClientStore.getState().client?.stopClient();
        useClientStore.setState({ phase: "locked", client: null });
      });
  });
}

export async function startSession(account: Account, opts: { takeOver?: boolean } = {}): Promise<void> {
  const secrets = await loadSecrets(account.userId);
  if (!secrets) {
    await forgetAccount(account.userId);
    useClientStore.setState({ phase: "signedOut" });
    return;
  }
  if (!(await acquireTabLock(account.userId, !!opts.takeOver))) {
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
  const unsent = store.getPendingEvents.bind(store);
  store.getPendingEvents = async (roomId) => onlyUnsent(await unsent(roomId));
  const client = createClient({
    baseUrl: account.baseUrl,
    accessToken: secrets.accessToken,
    refreshToken: secrets.refreshToken,
    userId: account.userId,
    deviceId: account.deviceId,
    oauthClientId: account.oauthClientId,
    onTokenRefresh: (t) => updateTokens(account.userId, { accessToken: t.accessToken, refreshToken: t.refreshToken }),
    store,
    timelineSupport: true,
    cryptoCallbacks,
    fallbackICEServerAllowed: false,
    unstableMSC1763Retention: true,
    localTimeoutMs: 60_000,
    fetchFn: fetchWithLivePolls,
  });

  await store.startup();
  await client.initRustCrypto({ cryptoDatabasePrefix: cryptoPrefix(account), storageKey: base64ToBytes(secrets.storageKey) });
  readyToEncrypt(client);
  neverInTheClear(client);
  const bundle = takeSecretsBundle(account.userId);
  if (bundle) await client.getCrypto()!.importSecretsBundle!(bundle).catch((e) => console.warn("Could not import encryption secrets", e));

  const stopWatching = watchHealth(client, store);
  // The SDK only finds out about a dead connection after minutes. Until the server answers, the list isn't up to date.
  whenInDoubt(() => useClientStore.getState().connection === "online" && useClientStore.setState({ connection: "updating" }));
  client.on(ClientEvent.Sync, (state) => state === SyncState.Stopped && stopWatching());
  client.on(HttpApiEvent.SessionLoggedOut, (e) => void onServerLogout(account, client, e.data?.soft_logout === true));
  client.on(ClientEvent.Sync, (state, _, data) => {
    if (state === SyncState.Syncing && !data?.fromCache) heardAt = Date.now();
    const connection: Connection =
      state === SyncState.Syncing || state === SyncState.Prepared ? "online"
      : state === SyncState.Catchup ? "updating"
      : state === SyncState.Reconnecting || state === SyncState.Error ? "offline"
      : "connecting";
    if (useClientStore.getState().connection !== connection) useClientStore.setState({ connection });
    if (state === SyncState.Prepared && useClientStore.getState().phase === "starting") {
      useClientStore.setState({ phase: "ready", client });
    }
    if (state === SyncState.Syncing) void mendStates(client);
    if (state === SyncState.Error && useClientStore.getState().phase === "starting") {
      useClientStore.setState({ error: "Can't reach the server. Retrying…" });
    }
  });

  await client.startClient({
    initialSyncLimit: 20,
    lazyLoadMembers: true,
    threadSupport: true,
    pendingEventOrdering: PendingEventOrdering.Detached,
    clientWellKnownPollPeriod: 2 * 60 * 60,
  });
  const profile = await client.getProfileInfo(account.userId).catch(() => null);
  if (profile) updateAccount(account.userId, { displayName: profile.displayname, avatarMxc: profile.avatar_url });
}

async function wipe(account: Account, client: MatrixClient): Promise<void> {
  client.stopClient();
  await client.clearStores({ cryptoDatabasePrefix: cryptoPrefix(account) }).catch((e) => console.warn("Could not clear local data", e));
  await forgetPushText().catch(() => undefined);
  await forgetThreads(account.userId).catch(() => undefined);
  await forgetHistory(account.userId).catch(() => undefined);
  await forgetAccount(account.userId);
}

/**
 * A soft logout means that the server wants to see the person again, for example because a renewed token got lost on the way.
 * The device stays the same, and so do its keys: some may not be in the backup yet.
 */
async function onServerLogout(account: Account, client: MatrixClient, soft: boolean): Promise<void> {
  if (useClientStore.getState().phase === "signedOut") return;
  if (soft) {
    client.stopClient();
    updateAccount(account.userId, { ended: true });
  } else await wipe(account, client);
  releaseTab();
  useClientStore.setState({ phase: "signedOut", client: null, signedOutByServer: true });
}

export async function signOut(account: Account): Promise<void> {
  const client = getClient();
  // Local data goes even when the server can't be reached; the user asked to leave this device.
  await client.logout(true).catch((e) => console.warn("Server logout failed", e));
  await wipe(account, client);
  location.reload();
}

/** Forces an immediate reconnect, for example when the app returns to the foreground. */
export function pokeSync(): void {
  useClientStore.getState().client?.retryImmediately();
  revivePolls();
}
