/**
 * The SDK keeps the last messages of each chat for the next start. It kept a deleted message next to the news that it was
 * deleted: nobody saw the text, but it was still on the device. Messages keep their place, as the way to older ones hangs
 * on it. Runs wherever the news are kept, so in the worker as well.
 */
import { SyncAccumulator } from "matrix-js-sdk/lib/sync-accumulator";
import { deletedIn, withoutDeleted } from "./deleted";

interface Inside { joinRooms: Record<string, { _timeline: { event: object }[] } | undefined> }

const { accumulate } = SyncAccumulator.prototype;
SyncAccumulator.prototype.accumulate = function (this: SyncAccumulator, ...args: Parameters<typeof accumulate>) {
  accumulate.apply(this, args);
  // Whatever goes wrong here must not hold up the news.
  try {
    for (const [roomId, room] of Object.entries(args[0].rooms?.join ?? {})) {
      const deleted = deletedIn(room.timeline?.events ?? []);
      if (deleted.size) for (const item of (this as unknown as Inside).joinRooms[roomId]?._timeline ?? []) item.event = withoutDeleted(item.event, deleted);
    }
  } catch (e) {
    console.warn("Could not take out deleted messages", e);
  }
};
