import { expect, test } from "vitest";
import { arrange } from "@/matrix/folders";
import { moved, slotFor } from "@/ui/reorder";

test("a dragged row takes the place of the row whose middle it has passed", () => {
  const rows = [50, 50, 80, 50];
  expect(slotFor(rows, 0, 24)).toBe(0);
  expect(slotFor(rows, 0, 26)).toBe(1);
  expect(slotFor(rows, 0, 89)).toBe(1);
  expect(slotFor(rows, 0, 91)).toBe(2);
  expect(slotFor(rows, 0, 900)).toBe(3);
  expect(slotFor(rows, 3, -39)).toBe(3);
  expect(slotFor(rows, 3, -41)).toBe(2);
  expect(slotFor(rows, 3, -900)).toBe(0);
  expect(moved(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
  expect(moved(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
});

test("folders and spaces keep the chosen order, and new ones come last", () => {
  const tabs = ["work", "space:!a", "space:!b", "new"].map((id) => ({ id }));
  expect(arrange(tabs, ["space:!b", "gone", "work", "space:!a"]).map((t) => t.id)).toEqual(["space:!b", "work", "space:!a", "new"]);
  expect(arrange(tabs, [])).toEqual(tabs);
});
