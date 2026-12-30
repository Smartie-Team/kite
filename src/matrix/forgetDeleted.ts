/**
 * The SDK keeps the last messages of each chat for the next start. It kept a deleted message next to the news that it was
 * deleted: nobody saw the text, but it was still on the device. Messages keep their place, as the way to older ones hangs
 * on it. Runs wherever the news are kept, so in the worker as well.
 */
import { SyncAccumulator } from "matrix-js-sdk/lib/sync-accumulator";

interface Raw { event_id?: string; type: string; state_key?: string; redacts?: string; content?: { redacts?: string }; unsigned?: { redacted_because?: object; "m.relations"?: { "m.thread"?: { latest_event?: Raw } } } }
interface Inside { joinRooms: Record<string, { _timeline: { event: Raw }[] } | undefined> }

const { accumulate } = SyncAccumulator.prototype;
SyncAccumulator.prototype.accumulate = function (this: SyncAccumulator, ...args: Parameters<typeof accumulate>) {
  accumulate.apply(this, args);
  // Whatever goes wrong here must not hold up the news.
  try {
    for (const [roomId, room] of Object.entries(args[0].rooms?.join ?? {})) blank((this as unknown as Inside).joinRooms[roomId]?._timeline ?? [], (room.timeline?.events ?? []) as unknown as Raw[]);
  } catch (e) {
    console.warn("Could not take out deleted messages", e);
  }
};

function blank(kept: { event: Raw }[], news: Raw[]): void {
  const deleted = new Map(news.filter((e) => e.type === "m.room.redaction").flatMap((e) => [e.redacts, e.content?.redacts].map((id) => [id, e] as const)));
  deleted.delete(undefined);
  if (!deleted.size) return;
  // What a chat's state says stays: who's in it has to be known even after someone was removed along with their messages.
  const without = (e: Raw): Raw => (deleted.has(e.event_id) && e.state_key === undefined ? { ...e, content: {}, unsigned: { redacted_because: deleted.get(e.event_id)! } } : e);
  for (const item of kept) {
    item.event = without(item.event);
    const about = item.event.unsigned?.["m.relations"];
    const last = about?.["m.thread"]?.latest_event;
    if (last && deleted.has(last.event_id)) item.event = { ...item.event, unsigned: { ...item.event.unsigned, "m.relations": { ...about, "m.thread": { ...about["m.thread"], latest_event: without(last) } } } };
  }
}
