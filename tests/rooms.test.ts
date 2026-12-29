import { describe, expect, it } from "vitest";
import { eventLevels, sortChats, type Chat } from "@/matrix/rooms";

describe("eventLevels", () => {
  it("keeps owner-only settings owner-only when we add our own", () => {
    const l = eventLevels("12", { "m.reaction": 0 });
    expect(l["m.reaction"]).toBe(0);
    for (const t of ["m.room.power_levels", "m.room.encryption", "m.room.history_visibility", "m.room.server_acl"]) expect(l[t]).toBe(100);
  });
  it("never sets a level nobody can reach in older room versions", () => {
    expect(eventLevels("11", {})["m.room.tombstone"]).toBe(100);
    expect(eventLevels("12", {})["m.room.tombstone"]).toBe(150);
  });
});

describe("the order of chats", () => {
  const order = (...list: Partial<Chat>[]) => sortChats(new Map(list.map((c) => [c.roomId!, { kind: "group", pinned: false, pinOrder: 0, ts: 0, ...c } as Chat])));
  it("puts pinned chats first in the person's own order, then the newest", () => {
    expect(order({ roomId: "old", ts: 1 }, { roomId: "pin2", pinned: true, pinOrder: 0.6, ts: 9 }, { roomId: "new", ts: 5 }, { roomId: "pin1", pinned: true, pinOrder: 0.2 })).toEqual(["pin1", "pin2", "new", "old"]);
  });
  it("shows an invitation without a time above the chats, not below them all", () => {
    expect(order({ roomId: "new", ts: 5 }, { roomId: "asked", membership: "invite" }, { roomId: "pin", pinned: true })).toEqual(["pin", "asked", "new"]);
  });
  it("doesn't shuffle chats with the same time", () => {
    expect(order({ roomId: "a", ts: 5 }, { roomId: "b", ts: 5 }, { roomId: "c", ts: 5 })).toEqual(["a", "b", "c"]);
  });
});
