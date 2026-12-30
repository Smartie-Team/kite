/** Gets chats ready before they're opened, so the first time looks like every other time. */
import { Direction, RoomEvent, TimelineWindow, type EventTimelineSet, type MatrixClient, type Room } from "matrix-js-sdk";
import { useClientStore } from "./client";
import { isVisible } from "./events";
import { keepMore } from "./offline";
import { useChats } from "./rooms";

const CHATS = 12;
/** Enough to fill a phone's screen and a bit more. */
const ENOUGH = 24;
const done = new WeakMap<MatrixClient, Set<string>>();
/** Chats that start over after a gap. The news may be nothing but reactions, and then the row had nothing to show. */
const afterGap = new Set<string>();
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function warm(client: MatrixClient, room: Room): Promise<void> {
  // The same loader as an open chat uses, so if someone opens it meanwhile they share the request.
  const w = new TimelineWindow(client, room.getUnfilteredTimelineSet(), { windowLimit: 200 });
  await w.load(undefined, 40);
  for (let i = 0; i < 2 && w.getEvents().filter((e) => isVisible(e, room)).length < ENOUGH && w.canPaginate(Direction.Backward); i++) await w.paginate(Direction.Backward, 30);
  await room.decryptAllEvents();
}

/** Starts decrypting as soon as a finger is on the chat, about a tenth of a second before it opens. */
export const warmNow = (roomId: string) => void useClientStore.getState().client?.getRoom(roomId)?.decryptAllEvents().catch(() => undefined);

/** Quietly goes through the chats at the top of the list, one at a time. */
export function keepWarm(): () => void {
  let stopped = false;
  void (async () => {
    await pause(1200);
    while (!stopped) {
      const { client, connection } = useClientStore.getState();
      const { order, chats } = useChats.getState();
      if (client && connection === "online" && !document.hidden) {
        if (!done.has(client)) {
          done.set(client, new Set());
          afterGap.clear();
          client.on(RoomEvent.TimelineReset, (room: Room | undefined, set: EventTimelineSet) => {
            if (!room || set !== room.getUnfilteredTimelineSet()) return;
            done.get(client)!.delete(room.roomId);
            afterGap.add(room.roomId);
          });
        }
        const seen = done.get(client)!;
        const next = order.filter((id) => chats.get(id)?.membership === "join" && chats.get(id)?.kind !== "space")
          .find((id, i) => !seen.has(id) && (i < CHATS || (afterGap.has(id) && !chats.get(id)!.preview)));
        const room = next && client.getRoom(next);
        if (next) seen.add(next);
        if (room) {
          await warm(client, room).catch(() => undefined); // It loads when opened, as before.
          await keepMore(client, room).catch((e) => console.warn("Could not keep more of a chat", e));
          await pause(120);
          continue;
        }
      }
      await pause(3000);
    }
  })();
  return () => void (stopped = true);
}
