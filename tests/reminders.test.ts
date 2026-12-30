import { describe, expect, it } from "vitest";
import { dueReminders, readReminders, reminderTimes } from "@/matrix/reminders";

const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute);
const named = (now: Date) => Object.fromEntries(reminderTimes(now).map(([label, t]) => [label, new Date(t)]));

describe("reminders", () => {
  it("offer times that make sense at that hour", () => {
    // The 30th of December 2026 is a Wednesday.
    expect(named(at(30, 10))).toEqual({ "In an hour": at(30, 11), "This evening": at(30, 20), "Tomorrow morning": at(31, 9), "Next week": new Date(2027, 0, 4, 9) });
    expect(Object.keys(named(at(30, 19)))).not.toContain("This evening");
    // On a Monday "next week" isn't today, and on a Sunday it's the day after.
    expect(named(at(28, 10))["Next week"]).toEqual(new Date(2027, 0, 4, 9));
    expect(named(at(27, 10))["Next week"]).toEqual(at(28, 9));
  });
  it("take only what makes sense from the account's data, the next one first", () => {
    expect(readReminders({ items: { $b: { room: "!r", at: 20 }, $a: { room: "!r", thread: "$t", at: 10 }, $c: { room: 5, at: 1 }, $d: { room: "!r", at: "soon" }, $e: null } }))
      .toEqual([{ eventId: "$a", roomId: "!r", threadId: "$t", at: 10 }, { eventId: "$b", roomId: "!r", at: 20 }]);
    for (const junk of [undefined, null, {}, { items: [] }, { items: "x" }]) expect(readReminders(junk)).toEqual([]);
  });
  it("come up when it's time", () => {
    const all = readReminders({ items: { $a: { room: "!r", at: 10 }, $b: { room: "!r", at: 20 } } });
    expect([9, 10, 25].map((now) => dueReminders({ all, now }).length)).toEqual([0, 1, 2]);
  });
});
