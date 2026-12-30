/**
 * What happens while nobody looks. iPhones freeze apps that were left and later throw them away, so Kite uses the time
 * it gets, stays small, and remembers where you were in case it has to start again. The native half: Background.swift.
 */
import { carryOut } from "./matrix/answers";
import { clearReadNotifications } from "./matrix/notify";
import { savePushText } from "./matrix/pushText";
import { ClientEvent, SyncState } from "matrix-js-sdk";
import { pokeSync, useClientStore } from "./matrix/client";
import { countArrived } from "./matrix/counts";
import { freeMedia } from "./matrix/media";
import { useChats } from "./matrix/rooms";
import { activeAccount, PLACE } from "./matrix/session";
import { isTouch, platform } from "./platform";
import { freeSpeech } from "./speech";
import { useUi, type InfoPage } from "./ui/store";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ---------- where you were ---------- */

/** After longer than this, people come back for something new rather than for what they left. */
const FRESH_MS = 60 * 60_000;
interface Place { user: string; at: number; tab: string; roomId: string | null; info: InfoPage[]; eventId: string | null }

/** The message at the top of the screen, unless the chat shows its newest ones. */
function reading(): string | null {
  const s = document.querySelector<HTMLElement>(".chat .timeline");
  if (!s || -s.scrollTop < 300) return null;
  const { top } = s.getBoundingClientRect();
  const row = [...s.querySelectorAll<HTMLElement>(".message[data-id^='$']")].find((el) => el.getBoundingClientRect().top >= top);
  return row?.dataset.id ?? null;
}
function savePlace(): void {
  const { tab, roomId, info } = useUi.getState();
  const user = activeAccount()?.userId;
  const { client, phase } = useClientStore.getState();
  // On the way out of an account, the next one is active already.
  if (!user || phase !== "ready" || client?.getUserId() !== user) return;
  localStorage.setItem(PLACE, JSON.stringify({ user, at: Date.now(), tab, roomId, info, eventId: roomId && !info.length ? reading() : null } satisfies Place));
}
let stopWaiting: () => void = () => undefined;
/** A tapped notification says where to go, so the old place no longer matters. */
export const forgetPlace = () => stopWaiting();
/** Goes back to the chat that was open when the app was closed or thrown away a short while ago. */
export function restorePlace(): void {
  try {
    const p = JSON.parse(localStorage.getItem(PLACE) ?? "null") as Place | null;
    if (!p || p.user !== activeAccount()?.userId || Date.now() - p.at > FRESH_MS) return;
    // A thread opened from the inbox has no chat underneath.
    const { roomId } = p;
    const first = p.info[0];
    const wanted = roomId ?? (first && "roomId" in first ? first.roomId : null);
    if (p.tab === "threads") useUi.setState({ tab: "threads" });
    if (!wanted) return;
    const go = () => {
      if (!roomId) return useUi.setState({ info: p.info });
      useUi.getState().openRoom(roomId, p.eventId ?? undefined, true);
      // Settings were a detour, not where someone was.
      useUi.setState({ ...(p.tab === "settings" ? {} : { tab: p.tab as never }), info: p.info });
    };
    if (useChats.getState().chats.has(wanted)) return go();
    // A chat that isn't stored on the device yet comes with the first answer from the server.
    const stop = () => (offChats(), offUi(), clearTimeout(timer));
    stopWaiting = stop;
    const offChats = useChats.subscribe((s) => s.chats.has(wanted) && (stop(), go()));
    const offUi = useUi.subscribe(stop); // Whatever someone does meanwhile matters more.
    const timer = setTimeout(stop, 10_000);
  } catch { /* Then it starts with the chat list. */ }
}
/** The SDK writes chats to the device every five minutes. Doing it on leaving makes the next start quick and complete. */
const storeNow = () => void useClientStore.getState().client?.store.save(true).catch(() => undefined);
export function watchPlace(): void {
  const save = () => document.hidden && (savePlace(), storeNow());
  document.addEventListener("visibilitychange", save);
  addEventListener("pagehide", savePlace);
  // A crash gives no warning, so note every change of chat too.
  useUi.subscribe((s, prev) => (s.roomId !== prev.roomId || s.info !== prev.info || s.tab !== prev.tab) && savePlace());
}

/* ---------- called by the iPhone app ---------- */

/** The speech model is by far the biggest thing in memory, and it loads again in a moment. */
const free = () => (freeSpeech(), freeMedia());

/** Finishes one round with the server, and gives new messages time to be decrypted and announced. */
async function catchUp(): Promise<void> {
  const { client } = useClientStore.getState();
  if (!client) return;
  pokeSync();
  await Promise.race([
    wait(20_000),
    new Promise<void>((resolve) => {
      const onSync = (state: SyncState) => {
        if (state !== SyncState.Syncing) return;
        client.off(ClientEvent.Sync, onSync);
        resolve();
      };
      client.on(ClientEvent.Sync, onSync);
    }),
  ]);
  await wait(2500);
  clearReadNotifications();
  await savePushText();
}
/** From Wi-Fi to 5G, or a VPN that came back. Requests that are out may wait for a connection that's gone. */
async function networkChanged(): Promise<void> {
  pokeSync();
}
const PUSHED = "kite.pushWorkedAt";
/** `left` comes with a push that only says how many messages are still unread. */
async function pushed(left?: number): Promise<void> {
  localStorage.setItem(PUSHED, String(Date.now()));
  const userId = activeAccount()?.userId;
  if (userId && left === undefined) void countArrived(userId);
  await catchUp();
  if (userId) await countArrived(userId, left);
}
/** Someone replied on a notification, or marked it as read there. iOS may have started Kite only for this. */
async function answer(): Promise<void> {
  const until = Date.now() + 20_000;
  while (useClientStore.getState().phase !== "ready" && Date.now() < until) await wait(100);
  await carryOut();
}
/** iOS allows about 30 seconds after the app is left. Until then messages keep coming, and what's being sent gets sent. */
async function leave(): Promise<void> {
  savePlace();
  await savePushText();
  freeSpeech();
  const until = Date.now() + 25_000;
  let freed = false;
  while (document.hidden && Date.now() < until) {
    await wait(500);
    if (!freed && Date.now() > until - 15_000) freed = (free(), true);
  }
}
if (platform === "ios" || isTouch) Object.assign(window, { kiteBackground: { catchUp, leave, free, pushed, networkChanged, answer } });
