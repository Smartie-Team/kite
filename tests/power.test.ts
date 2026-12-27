import { MatrixEvent, RoomState } from "matrix-js-sdk";
import { describe, expect, it, vi } from "vitest";
import { mendStates } from "@/matrix/sdkFixes";

const ROOM = "!r:x";
const state = (type: string, key: string, sender: string, content: object) =>
  new MatrixEvent({ type, state_key: key, room_id: ROOM, sender, content, event_id: `$${type}${key}`, origin_server_ts: 1 } as never);
const create = state("m.room.create", "", "@glass:x", { room_version: "12", additional_creators: ["@me:x"] });
const levels = state("m.room.power_levels", "", "@glass:x", { users: { "@mod:x": 50 }, users_default: 0, state_default: 50 });
const people = ["@glass:x", "@me:x", "@mod:x", "@guest:x"].map((id) => state("m.room.member", id, id, { membership: "join" }));

describe("a copy of a room's state", () => {
  it.each([["first", [create, levels, ...people]], ["last", [...people, levels, create]], ["in between", [levels, create, ...people]]])("keeps what everyone may do when the room's creation comes %s", (_, events) => {
    const room = new RoomState(ROOM);
    room.setStateEvents(events);
    const copy = room.clone().clone();
    for (const s of [room, copy]) {
      expect(["@glass:x", "@me:x", "@mod:x", "@guest:x"].map((id) => s.getMember(id)!.powerLevel)).toEqual([Infinity, Infinity, 50, 0]);
      expect(s.maySendStateEvent("m.room.name", "@me:x")).toBe(true);
      expect(s.maySendStateEvent("m.room.name", "@guest:x")).toBe(false);
    }
  });
});

it("asks the server once for a creation that's missing, and again only if that failed", async () => {
  const currentState = new RoomState(ROOM);
  currentState.setStateEvents([levels, ...people]);
  const room = { roomId: ROOM, currentState, getMyMembership: () => "join" };
  let down = true;
  const roomState = vi.fn(async () => { if (down) throw new Error("offline"); return [create, levels, ...people].map((e) => e.event); });
  const client = { getRooms: () => [room], roomState, getEventMapper: () => (e: object) => new MatrixEvent(e) } as never;
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  await mendStates(client);
  expect(currentState.maySendStateEvent("m.room.name", "@me:x")).toBe(false);
  down = false;
  await mendStates(client);
  await mendStates(client);
  expect(roomState).toHaveBeenCalledTimes(2);
  expect(currentState.maySendStateEvent("m.room.name", "@me:x")).toBe(true);
  expect(currentState.maySendStateEvent("m.room.name", "@guest:x")).toBe(false);
  warn.mockRestore();
});
