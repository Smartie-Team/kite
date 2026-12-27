/**
 * Lets the SDK find reactions, edits and votes that aren't part of the loaded history.
 *
 * A chat starts from the last events stored on the device. If a reaction is among them but its message is older, the SDK
 * can't tell where the reaction belongs and keeps it only in the list of reactions. When it's taken back, the SDK looks for
 * it in the history, doesn't find it and drops the removal, so it stayed on screen for good. `findEventById` is what the
 * SDK looks things up with, for its own removals and for the server's.
 */
import { Room, THREAD_RELATION_TYPE, type MatrixEvent, type Relations } from "matrix-js-sdk";

type ByParent = Map<string, Map<string, Map<string, Relations>>>;
function inRelations(room: Room, id: string): MatrixEvent | undefined {
  for (const byType of (room.relations as unknown as { relations: ByParent }).relations.values())
    for (const byEvent of byType.values())
      for (const list of byEvent.values()) for (const ev of list.getRelations()) if (ev.getId() === id) return ev;
  return undefined;
}

const find = Room.prototype.findEventById;
Room.prototype.findEventById = function (id: string) {
  const ev = find.call(this, id);
  if (!ev) return inRelations(this, id);
  if (!ev.isRelation() || ev.isRelation(THREAD_RELATION_TYPE.name)) return ev;
  // Its place in the history may have loaded later. What's shown is still built from the one in the list.
  return this.relations.getAllChildEventsForEvent(ev.relationEventId!).find((e) => e.getId() === id) ?? ev;
};
