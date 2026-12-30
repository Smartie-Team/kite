import { forgetRounds } from "./rounds";
import { createClient } from "matrix-js-sdk";
import { openDrafts } from "@/drafts";
import { setAlone, stayOpen, useLocked, type Codes } from "@/lock";
import { deviceModel, forgetFiles, forgetSecrets, leaving, notifications, secureStore, setBadge } from "@/platform";
import { forgetSealKey } from "@/sealed";
import { setSettings } from "@/settings";
import { useClientStore } from "./client";
import { forgetHistory } from "./offline";
import { forgetPushText } from "./pushText";
import { useChats } from "./rooms";
import { activeAccount, databasesOf, deleteDatabases, forgetAccount, leftName, listAccounts, loadSecrets, newKeyName, orphans, secretKey, setActiveAccount, type Account, type Secrets } from "./session";
import { forgetSearch } from "./searchIndex";
import { forgetThreads } from "./threadStore";

/**
 * Deletes everything from the device, or everything but one account.
 *
 * The keys go first. Without them the encrypted chats are lost at once, even if someone turns the device off a moment later.
 * What was to be done is written down before that, and the next start finishes it. The databases also need that start:
 * while a page has one open, nobody can delete it.
 */
interface Order {
  gone: Account[];
  keep?: Account;
  codes?: Codes;
  /** Accounts that went before and left a recovery key in the Keychain. */
  orphans?: string[];
  /** How often the start after it has tried. */
  tries?: number;
}
const ORDER = "kite.erasing";
/** What belongs to the device, or is kept apart for each account. The rest goes. */
const SHARED = ["accounts", "active", "settings", "lock", "drafts", "scheduledTexts", "draftSync", "settingsSync", "sidebar", "info", "pushWorkedAt", "codes", "tries", "sealKey", "erasing", "language"].map((k) => `kite.${k}`);
const LOGOUT_MS = 4000;
/** A page with nothing open can delete everything. If it still can't after this many starts, another one won't help. */
const STARTS = 4;

/** Whether it got done, and in time. What fails mustn't hold up the rest. */
const within = (ms: number, work: Promise<unknown>): Promise<boolean> => Promise.race([
  work.then((r) => r !== false, (e: unknown) => (console.warn("Could not delete something", e), false)),
  new Promise<boolean>((r) => setTimeout(() => r(false), ms)),
]);
/** Gone means that it's no longer there, not that nobody complained. */
const removeSecret = (key: string) => within(2000, secureStore.remove(key).then(async () => (await secureStore.get(key)) === null));

/** True once nothing of it is left. */
async function sweep({ gone, keep, codes, orphans = [] }: Order, busy: string[] = []): Promise<boolean> {
  const done: boolean[] = [];
  const names = [...gone.flatMap((a) => [secretKey(a.userId), newKeyName(a.userId), leftName(a.userId), `kite.count.${a.pushTag}`]), ...orphans.filter((u) => u !== keep?.userId).map(newKeyName)];
  done.push(...(await Promise.all(names.map(removeSecret))));
  if (codes) done.push(await within(2000, setAlone(codes)));
  if (!keep) {
    done.push(...(await Promise.all([within(2000, forgetSealKey()), removeSecret("kite.codes"), removeSecret("kite.tries")])));
    // Also what a Kite that was deleted from the device has left in the Keychain.
    done.push(await within(3000, forgetSecrets()));
    if (deviceModel) await within(3000, deviceModel.remove());
  }
  done.push(await within(2000, forgetPushText()), await within(3000, forgetFiles()));
  if (keep) {
    setActiveAccount(keep.userId);
    for (const a of gone) {
      done.push(await within(3000, forgetAccount(a.userId)));
      done.push(await within(2000, Promise.all([forgetThreads(a.userId), forgetHistory(a.userId), forgetSearch(a.userId)])));
    }
    setSettings({ foldedInbox: [] }); // Names chats of any account.
  }
  for (const key of Object.keys(localStorage)) {
    const kept = keep && (SHARED.includes(key) || key.endsWith(`.${keep.userId}`) || key.includes(`.${keep.userId}.`));
    if (!kept && key !== ORDER) localStorage.removeItem(key);
  }
  forgetRounds();
  sessionStorage.clear();
  const safe = [...busy, ...(keep ? [...databasesOf(keep), "kite-threads", "kite-history", "kite-search", "kite-speech"] : [])];
  // Also its message keys from an earlier sign-in, which may still have to move over.
  const mine = keep && `kite-crypto-${keep.userId}-`;
  const databases = (await indexedDB.databases()).map((d) => d.name!).filter((name) => !safe.includes(name) && !(mine && name.startsWith(mine)));
  done.push(await within(3000, deleteDatabases(databases)));
  return !busy.length && done.every(Boolean);
}

/** Ends the session on the server, which also stops its notifications. Without a network it stays there until someone removes the device. */
async function endSession(a: Account, s: Secrets): Promise<void> {
  await createClient({ baseUrl: a.baseUrl, userId: a.userId, deviceId: a.deviceId, accessToken: s.accessToken, refreshToken: s.refreshToken, oauthClientId: a.oauthClientId }).logout();
}

/** If the account to keep isn't here, everything goes. All the others were meant to, and under pressure a passcode has to work. */
export async function erase(only?: { userId: string; codes: Codes }): Promise<void> {
  const accounts = listAccounts();
  const keep = accounts.find((a) => a.userId === only?.userId);
  const gone = accounts.filter((a) => a !== keep);
  const order: Order = { gone, keep, codes: keep && only?.codes, orphans: orphans() };
  try {
    localStorage.setItem(ORDER, JSON.stringify(order));
  } catch (e) {
    // No room left to write it down. The keys go all the same, and only what this page has open stays.
    console.warn("Deleting without a note", e);
  }
  leaving();
  const { client, phase } = useClientStore.getState();
  client?.stopClient();
  // An account that's only just opening still reads its databases. They go after the restart, and their keys right now.
  const active = activeAccount();
  const busy = active && phase !== "ready" ? databasesOf(active) : [];
  const rooms = [...useChats.getState().chats.keys()];
  // In memory only, to tell the servers. The keys don't wait for it.
  const secrets = await Promise.all(gone.map((a) => Promise.race([loadSecrets(a.userId).catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 1000))])));
  await sweep(order, busy).catch((e: unknown) => console.warn("Will finish deleting after the restart", e));
  await Promise.all([
    within(2000, notifications.forget(rooms, !keep)),
    within(1000, setBadge(0)),
    within(LOGOUT_MS, Promise.allSettled(gone.map((a, i) => (secrets[i] ? endSession(a, secrets[i]) : undefined)))),
  ]);
  if (keep) stayOpen();
  location.reload();
}

/** Deletes what the last page couldn't. Then the page has to load once more, as it may have read some of it. */
export async function finishErasing(): Promise<boolean> {
  const raw = localStorage.getItem(ORDER);
  if (!raw) return false;
  const order = JSON.parse(raw) as Order;
  if (order.keep) await openDrafts();
  const clean = await sweep(order).catch((e: unknown) => (console.warn("Could not delete everything", e), false));
  await Promise.all([within(2000, notifications.forget([], !order.keep)), within(1000, setBadge(0))]);
  const tries = (order.tries ?? 0) + 1;
  if (clean || tries >= STARTS) localStorage.removeItem(ORDER);
  else localStorage.setItem(ORDER, JSON.stringify({ ...order, tries } satisfies Order));
  if (order.keep && !useLocked.getState().locked) stayOpen();
  location.reload();
  return true;
}
