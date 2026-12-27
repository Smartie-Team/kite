import { MatrixEvent, RelationType, Room, type MatrixClient } from "matrix-js-sdk";
import { expect, it, vi } from "vitest";
import "@/matrix/looseRelations";

const client = { getSafeUserId: () => "@me:hs", getUserId: () => "@me:hs", supportsThreads: () => true, decryptEventIfNeeded: async () => undefined, on: vi.fn(), off: vi.fn() } as unknown as MatrixClient;
const heart = (id: string) => new MatrixEvent({ type: "m.reaction", event_id: id, room_id: "!r", sender: "@me:hs", origin_server_ts: 2, content: { "m.relates_to": { rel_type: RelationType.Annotation, event_id: "$old", key: "❤️" } } });
const removal = (of: string) => new MatrixEvent({ type: "m.room.redaction", event_id: "$gone", room_id: "!r", sender: "@me:hs", origin_server_ts: 3, redacts: of, content: { redacts: of } });

it("takes back a reaction whose message isn't loaded", async () => {
  const room = new Room("!r", client, "@me:hs");
  await room.addLiveEvents([heart("$heart")], { addToState: false });
  const shown = () => room.relations.getChildEventsForEvent("$old", RelationType.Annotation, "m.reaction")?.getRelations().filter((e) => !e.isRedacted()) ?? [];
  expect(shown()).toHaveLength(1);
  await room.addLiveEvents([removal("$heart")], { addToState: false });
  expect(shown()).toHaveLength(0);
});
