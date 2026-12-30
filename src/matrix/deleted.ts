/** What a deleted message leaves in the events that Kite keeps on the device, as the server sent them. */
interface Raw { event_id?: string; type?: string; state_key?: string; redacts?: string; content?: object; unsigned?: object }
interface About { latest_event?: Raw; count?: number }
type Relations = Record<string, unknown> & { "m.thread"?: About };

export type Deleted = ReadonlyMap<string | undefined, object>;
export const deletedIn = (events: Raw[]): Deleted =>
  new Map(events.filter((e) => e.type === "m.room.redaction").flatMap((e) => [e.redacts, (e.content as { redacts?: string } | undefined)?.redacts].filter((id) => id !== undefined).map((id) => [id, e] as const)));

/**
 * The event without anything from deleted messages. It keeps its place, but nothing of what was in it. The first message of
 * a thread has a copy of the last reply, and that brought deleted replies back: Kite built the thread from it after a start.
 */
export function withoutDeleted<T extends Raw>(e: T, deleted: Deleted): T {
  if (!deleted.size) return e;
  // What a chat's state says stays: who's in it has to be known even after someone was removed along with their messages.
  if (deleted.has(e.event_id) && e.state_key === undefined) return { ...e, content: {}, unsigned: { redacted_because: deleted.get(e.event_id) } };
  const relations = (e.unsigned as { "m.relations"?: Relations } | undefined)?.["m.relations"];
  const id = relations?.["m.thread"]?.latest_event?.event_id;
  if (!id || !deleted.has(id)) return e;
  // What the last one is now only the server knows, and it's asked whenever the thread is shown.
  const { "m.thread": _, ...rest } = relations!;
  return { ...e, unsigned: { ...e.unsigned, "m.relations": rest } };
}
