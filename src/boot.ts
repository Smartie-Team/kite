import { tr } from "@/i18n";
import { watchReceipts } from "./matrix/receipts";
import { forgetPlace, restorePlace, watchPlace } from "./background";
import { carryOut } from "./matrix/answers";
import { completeBrowserLogin, authErrorMessage } from "./matrix/auth";
import { answerFromPush, watchCalls } from "./matrix/calls";
import { pokeSync, startSession, useClientStore } from "./matrix/client";
import { watchCrypto } from "./matrix/crypto";
import { trimMediaCache } from "./matrix/media";
import { watchNotifications, watchPresence } from "./matrix/notify";
import { watchPushText } from "./matrix/pushText";
import "./matrix/looseRelations";
import { parseMatrixLink } from "./matrix/links";
import { watchChats } from "./matrix/rooms";
import { watchArchive } from "./matrix/archive";
import { keepHistory } from "@/matrix/offline";
import { watchSearch } from "@/matrix/searchIndex";
import { mendThreads } from "./matrix/threadLoad";
import { watchThreads } from "./matrix/threads";
import { watchThreadMarks } from "./matrix/threadMarks";
import { syncDrafts } from "./matrix/draftSync";
import { syncSettings } from "./matrix/settingsSync";
import { watchReminders } from "./matrix/reminders";
import { watchUnsent } from "./matrix/unsent";
import { activeAccount, listAccounts, setActiveAccount } from "./matrix/session";
import { moveSavedGifs } from "./matrix/stickers";
import { openLink, openNotified } from "./features/chat/navigate";
import { openShared } from "./features/compose/ForwardDialog";
import { answers, forgetOldWatches, onMenuCommand, onNativeOpen, onReturn, platform, type Notified } from "./platform";
import { openDrafts } from "./drafts";
import { reload } from "./sealed";
import { loadCodes, noteLast, stayOpenFor, useLocked, want } from "./lock";
import { finishErasing } from "./matrix/erase";
import { getSettings } from "./settings";
import { runCommand } from "./shortcuts";
import { toast, useUi } from "./ui/store";

const ADDING = "kite.addingAccount";
/** What to show once the other account is there. */
const OPEN = "kite.openRoom";
/** A notification tapped before the client was ready, usually the one that started the app. */
let pendingOpen: Notified | null = null;
/** Someone tapped a notification. It may be for another account. */
function openFromPush(about: Notified, tag?: string): void {
  forgetPlace();
  const account = tag ? listAccounts().find((a) => a.pushTag === tag) : undefined;
  if (account) want(account.userId);
  if (account && account.userId !== activeAccount()?.userId) switchAccount(account.userId, about);
  else if (useClientStore.getState().phase === "ready") open(about);
  else pendingOpen = about;
}
function open(about: Notified): void {
  void openNotified(about);
  if (about.callId) answerFromPush(about.callId);
}
export const isAddingAccount = () => sessionStorage.getItem(ADDING) === "1";
export function addAccount(): void {
  sessionStorage.setItem(ADDING, "1");
  stayOpenFor(activeAccount()?.userId);
  void reload();
}
export function stopAddingAccount(): void {
  sessionStorage.removeItem(ADDING);
  // Back from an account that has to sign in again, to one that doesn't.
  const other = listAccounts().find((a) => !a.ended);
  const next = activeAccount()?.ended && other ? other : activeAccount();
  stayOpenFor(next?.userId);
  if (next) setActiveAccount(next.userId);
  void reload();
}
/**
 * One client runs at a time; a reload guarantees nothing from the previous account lingers in memory. An account with another
 * passcode is locked when it opens.
 */
export function switchAccount(userId: string, about?: Notified): void {
  noteLast();
  stayOpenFor(userId);
  setActiveAccount(userId);
  if (about) sessionStorage.setItem(OPEN, JSON.stringify(about));
  void reload();
}

export async function startActiveAccount(): Promise<void> {
  sessionStorage.removeItem(ADDING);
  const account = activeAccount();
  if (!account || account.ended) return useClientStore.setState({ phase: "signedOut", signedOutByServer: !!account });
  try {
    await startSession(account);
  } catch (e) {
    console.error("Could not start", e);
    useClientStore.setState({ phase: "error", error: e instanceof Error ? e.message : tr`Something went wrong` });
  }
}

/** A chat link that arrived before the client was ready, or while Kite is locked: what it opens would lie above the lock screen. */
let pendingLink: string | null = null;
function openPending(): void {
  if (!pendingLink || useClientStore.getState().phase !== "ready" || useLocked.getState().locked) return;
  const url = pendingLink;
  pendingLink = null;
  openLink(url);
}
const openWhenReady = (url: string) => {
  // The share sheet opens Kite with an address of its own, which says no more than that.
  if (!parseMatrixLink(url)) return void openShared();
  pendingLink = url;
  openPending();
};
/** Both wait for an open account and an unlocked Kite, and look for themselves whether that's so. */
const seeWhatCame = () => (void openShared(), void carryOut());
useLocked.subscribe(() => (openPending(), seeWhatCame()));

let cleanups: (() => void)[] = [];
useClientStore.subscribe((s, prev) => {
  if (s.phase === "ready" && prev.phase !== "ready" && s.client) {
    const { client } = s;
    cleanups = [watchChats(client), syncSettings(client), syncDrafts(client), watchThreadMarks(client), watchThreads(client), mendThreads(client), keepHistory(client), watchSearch(client), watchArchive(client), watchCrypto(client), watchUnsent(client), watchReceipts(client), watchNotifications(client), watchReminders(client), watchPushText(client, activeAccount()!.baseUrl), watchPresence(client), watchCalls(client)];
    const limit = getSettings().cacheLimitMb;
    void moveSavedGifs(client).catch((e) => console.warn("Could not move saved GIFs", e));
    if (limit) void trimMediaCache(limit * 1024 * 1024);
    const asked = sessionStorage.getItem(OPEN);
    sessionStorage.removeItem(OPEN);
    const about = pendingOpen ?? (asked ? (JSON.parse(asked) as Notified) : null);
    pendingOpen = null;
    if (about) open(about);
    else restorePlace();
    openPending();
    seeWhatCame();
  }
  if (prev.phase === "ready" && s.phase !== "ready") {
    cleanups.forEach((f) => f());
    cleanups = [];
    useUi.setState({ roomId: null, info: [], modal: null, viewer: null, menu: null, settingsPage: null });
  }
});
watchPlace();

export async function boot(): Promise<void> {
  if (await finishErasing()) return;
  // Without its codes the lock screen stays, and says so when someone tries.
  await Promise.all([openDrafts(), loadCodes().catch((e: unknown) => console.error("Could not read the passcode", e))]);
  addEventListener("online", pokeSync);
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && pokeSync());
  void onNativeOpen({ room: openFromPush, url: openWhenReady });
  void onMenuCommand(runCommand);
  void answers.onNew(() => void carryOut());
  onReturn(seeWhatCame);
  forgetOldWatches();

  if (platform === "web") {
    const params = new URLSearchParams(location.search);
    if (params.has("code") || params.has("loginToken") || params.has("error")) {
      const url = location.href;
      history.replaceState(null, "", location.pathname);
      try {
        if (await completeBrowserLogin(url)) return startActiveAccount();
      } catch (e) {
        toast(authErrorMessage(e));
      }
    } else if (location.hash.length > 2) {
      // Same shape as matrix.to, so /#/@user:server and /#/!room links work on the web app's own address.
      openWhenReady(`https://matrix.to/${location.hash}`);
      history.replaceState(null, "", location.pathname);
    }
  }
  if (isAddingAccount()) return useClientStore.setState({ phase: "signedOut" });
  await startActiveAccount();
}
