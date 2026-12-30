import { tr } from "@/i18n";
import { getClient } from "@/matrix/client";
import type { Notified } from "@/platform";
import { layoutNow } from "@/ui/hooks";
import { hidesAddress } from "@/matrix/format";
import type { Place } from "@/matrix/inbox";
import { parseMatrixLink } from "@/matrix/links";
import { useChats } from "@/matrix/rooms";
import { openExternal } from "@/platform";
import { confirmDialog } from "@/ui/confirm";
import { openModal, useUi } from "@/ui/store";
import { createElement } from "react";
import { JoinDialog } from "../compose/JoinDialog";

/** Opens Matrix links inside the app and everything else in the browser. Pass the link's text to warn when it hides the address. */
export function openLink(href: string, text?: string): void {
  const link = parseMatrixLink(href);
  if (!link) {
    if (text === undefined || !hidesAddress(text, href)) return void openExternal(href);
    return confirmDialog({
      title: tr`Open this link?`,
      text: createElement("span", { className: "break" }, new URL(href).href),
      confirm: tr`Open`,
      onConfirm: () => void openExternal(href),
    });
  }
  const ui = useUi.getState();
  if (link.type === "user") return ui.pushInfo({ type: "user", userId: link.userId });
  const client = getClient();
  const room = link.id.startsWith("!")
    ? client.getRoom(link.id)
    : client.getRooms().find((r) => r.getCanonicalAlias() === link.id || r.getAltAliases().includes(link.id));
  if (room?.getMyMembership() === "join") return openChat(room.roomId, { eventId: link.eventId });
  openModal(createElement(JoinDialog, { address: link.id, via: link.via, eventId: link.eventId }));
}

/** Opens a chat. A space has no messages, so it opens as its tab above the chats. */
export function openChat(roomId: string, { eventId, space = getClient().getRoom(roomId)?.isSpaceRoom() }: { eventId?: string; space?: boolean } = {}): void {
  const ui = useUi.getState();
  if (!space) return eventId ? void openMessage(roomId, eventId) : ui.openRoom(roomId);
  ui.openRoom(null);
  useUi.setState({ tab: "chats", folderId: `space:${roomId}` });
}

/** The thread a message belongs to. A push may come before the message itself, so the server is asked, but not for long. */
export async function threadOf(roomId: string, eventId: string): Promise<string | null> {
  const client = getClient();
  const known = client.getRoom(roomId)?.findEventById(eventId);
  if (known) return known.threadRootId && known.threadRootId !== eventId ? known.threadRootId : null;
  const late = new Promise<null>((done) => setTimeout(() => done(null), 1500));
  const asked = client.fetchRoomEvent(roomId, eventId).then(({ content }) => {
    const r = content?.["m.relates_to"] as { rel_type?: string; event_id?: string } | undefined;
    return r?.rel_type === "m.thread" && typeof r.event_id === "string" ? r.event_id : null;
  });
  return Promise.race([asked.catch(() => null), late]);
}
/** Right after a start, chats that aren't stored on the device come with the first answer from the server. */
export function chatArrived(roomId: string): Promise<void> {
  if (useChats.getState().chats.has(roomId)) return Promise.resolve();
  return new Promise((done) => {
    const stop = () => (off(), clearTimeout(timer), done());
    const off = useChats.subscribe((s) => s.chats.has(roomId) && stop());
    const timer = setTimeout(stop, 10_000);
  });
}
/** On to the next thing to read. It comes up from below, where the finger pulled it from. */
export function openNext({ roomId, threadId }: Place): void {
  const ui = useUi.getState();
  useUi.setState({ rising: true });
  if (!threadId) ui.openRoom(roomId);
  else {
    if (ui.roomId !== roomId) ui.openRoom(layoutNow() === "compact" ? null : roomId);
    useUi.setState({ info: [{ type: "thread", roomId, threadId }] });
  }
  // By then it's on the screen, and whatever opens later comes from the side again.
  setTimeout(() => useUi.setState({ rising: false }), 100);
}
/** Shows one message, in the chat or in the thread it belongs to. */
export async function openMessage(roomId: string, eventId: string, threadId?: string | null): Promise<void> {
  const before = useUi.getState();
  const thread = threadId === undefined ? await threadOf(roomId, eventId) : threadId;
  const ui = useUi.getState();
  // Someone went elsewhere in the meantime.
  if (ui.roomId !== before.roomId || ui.info !== before.info) return;
  if (!thread) return ui.openRoom(roomId, eventId);
  if (ui.roomId !== roomId) ui.openRoom(layoutNow() === "compact" ? null : roomId);
  useUi.setState({ info: [{ type: "thread", roomId, threadId: thread, eventId }] });
}
/** Opens what a notification is about: the chat, or the thread when it was said in one. */
export async function openNotified({ roomId, eventId, threadId, reminder }: Notified): Promise<void> {
  if (reminder && eventId) return void (await chatArrived(roomId), await openMessage(roomId, eventId, threadId ?? null));
  const before = useUi.getState();
  const thread = threadId ?? (eventId ? await threadOf(roomId, eventId) : null);
  if (thread) await chatArrived(roomId);
  const ui = useUi.getState();
  // Someone went elsewhere in the meantime.
  if (ui.roomId !== before.roomId || ui.info !== before.info) return;
  if (!thread || !getClient().getRoom(roomId)) return ui.openRoom(roomId);
  // On a phone the thread comes alone, as from the inbox. The chat underneath hasn't been read by that.
  if (ui.roomId !== roomId) ui.openRoom(layoutNow() === "compact" ? null : roomId);
  useUi.setState({ info: [{ type: "thread", roomId, threadId: thread }] });
}
