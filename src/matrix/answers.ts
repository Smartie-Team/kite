import { tr } from "@/i18n";
import { ReceiptType, type MatrixClient, type MatrixEvent, type Room } from "matrix-js-sdk";
import { APP_NAME } from "@/config";
import { draftKeyOf, useDrafts } from "@/drafts";
import { chatArrived, threadOf } from "@/features/chat/navigate";
import { useLocked } from "@/lock";
import { answers, isAppFocused, notifications, type Answer } from "@/platform";
import { getSettings } from "@/settings";
import { onceUpToDate, pokeSync, useClientStore } from "./client";
import { putDraft } from "./draftSync";
import { textContent } from "./messages";
import { sendReceipt, sendReceiptFor } from "./receipts";
import { markRead, useChats } from "./rooms";
import { pushTag } from "./session";

/**
 * Carries out what people did on a notification: a reply, or "Mark as read". The app around the page keeps each of them until
 * it's done, because iOS may stop the page at any time, or start it only for this.
 */

/** After this long nobody expects a reply to go out by itself any more. It waits in the chat instead. */
const STALE_MS = 10 * 60_000;
const begun = new Map<string, Promise<void>>();
/** Replies that are messages by now, sent or failed. */
const inChat = new Set<string>();

export async function carryOut(): Promise<void> {
  const { client, phase } = useClientStore.getState();
  if (!client || phase !== "ready" || useLocked.getState().locked) return;
  const mine = pushTag(client.getSafeUserId());
  for (const a of await answers.waiting()) {
    // One for another account waits until that one is opened.
    if (begun.has(a.id) || (a.account && a.account !== mine)) continue;
    begun.set(a.id, handle(client, a).catch((e: unknown) => {
      console.warn("Could not carry out what was done on a notification", e);
      return notSent(client, a);
    }).then(() => answers.done(a.id)));
  }
  await Promise.all(begun.values());
}

async function handle(client: MatrixClient, a: Answer): Promise<void> {
  const { roomId, eventId } = a.about;
  const text = a.kind === "reply" ? a.text?.trim() : undefined;
  if (a.kind === "reply" && !text) return;
  if (text && Date.now() - a.at > STALE_MS) return keep(client, a, text);
  await chatArrived(roomId);
  const room = client.getRoom(roomId);
  if (!room) throw new Error(tr`The chat isn't there`);
  const threadId = a.about.threadId ?? (eventId ? await threadOf(roomId, eventId) : null);
  if (text) {
    // In a group others may have written in between, so the reply says what it's about.
    const direct = !!useChats.getState().chats.get(roomId)?.peerId;
    const replyTo = eventId && !direct ? await eventOf(client, room, eventId) : null;
    // The same name each time, so the server takes it only once, even if the page was stopped halfway.
    await client.sendEvent(roomId, threadId, "m.room.message" as never, textContent(text, { roomId, threadId, replyTo }) as never, `kite-answer-${a.id}`).catch(() => tell(a, tr`Open the chat to try again.`));
    inChat.add(a.id);
  }
  await read(client, room, threadId, eventId);
}

/** Up to the message the notification was about. What came after it is still news. */
async function read(client: MatrixClient, room: Room, threadId: string | null, eventId?: string): Promise<void> {
  const { sendReadReceipts } = getSettings();
  if (!eventId) return markRead(room.roomId, !sendReadReceipts);
  // Some servers take everything in a thread as read with any receipt, so first hear what there is.
  pokeSync();
  await Promise.race([new Promise<void>(onceUpToDate), new Promise((r) => setTimeout(r, 6000))]);
  const type = sendReadReceipts ? ReceiptType.Read : ReceiptType.ReadPrivate;
  const ev = room.findEventById(eventId);
  const place = threadId ? room.getThread(threadId) : room;
  const upTo = place?.getEventReadUpTo(client.getSafeUserId());
  // Read further already, here or on another device.
  if (upTo && (upTo === eventId || (room.compareEventOrdering(eventId, upTo) ?? 1) <= 0)) return;
  if (ev) await sendReceipt(client, room, ev, type);
  else await sendReceiptFor(client, { roomId: room.roomId, threadId: threadId ?? "main", eventId, type });
  if (!threadId) await client.setRoomReadMarkers(room.roomId, eventId).catch(() => undefined);
}

async function eventOf(client: MatrixClient, room: Room, eventId: string): Promise<MatrixEvent | null> {
  return room.findEventById(eventId) ?? (await client.fetchRoomEvent(room.roomId, eventId).then((raw) => client.getEventMapper()(raw), () => null));
}

function keep(client: MatrixClient, a: Answer, text: string): void {
  const key = draftKeyOf(client.getSafeUserId(), a.about.roomId, a.about.threadId);
  putDraft(key, [useDrafts.getState().drafts[key], text].filter(Boolean).join("\n"));
}

/** Something went wrong before the chat had the message. Its words wait in the text field there. */
async function notSent(client: MatrixClient, a: Answer): Promise<void> {
  const text = a.kind === "reply" && !inChat.has(a.id) && a.text?.trim();
  if (!text) return;
  keep(client, a, text);
  await tell(a, tr`It waits in the chat's text field.`);
}
/** The chat shows a message that failed, with a button to try again. But nobody is looking at the chat. */
async function tell(a: Answer, next: string): Promise<void> {
  if (isAppFocused()) return;
  const { roomId, threadId } = a.about;
  await notifications.show({ title: (getSettings().notifyPreview && useChats.getState().chats.get(roomId)?.name) || APP_NAME, body: tr`Your reply wasn't sent. ${next}`, roomId, threadId, onClick: () => undefined });
}
