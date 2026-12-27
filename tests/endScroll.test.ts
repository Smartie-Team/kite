import { expect, test } from "vitest";
import { landsAtStart } from "@/features/chat/endScroll";

// Telegram's cases (ChatHistoryEndScrollTests.swift), with y going down: the visible part runs from 100 to 700.
const visible = { top: 100, bottom: 700 };
const lands = (top: number, height: number) => landsAtStart({ top, height }, visible);

test("a message that isn't loaded yet is shown from its start", () => expect(landsAtStart(null, visible)).toBe(true));
test("a tall message below the screen is shown from its start", () => {
  expect(lands(1100, 900)).toBe(true);
  expect(lands(701, 900)).toBe(true);
  expect(lands(700, 900)).toBe(true);
  expect(lands(699.5, 900)).toBe(true); // Rounding at the edge.
  expect(lands(699, 900)).toBe(true);
});
test("once some of it shows, one tap goes to the end", () => {
  for (const top of [698.5, 698, 650, 120, 102, -200]) expect(lands(top, 900)).toBe(false);
});
test("after landing at its start, the next tap goes to the end", () => {
  expect(lands(100, 900)).toBe(false);
  expect(lands(100.5, 900)).toBe(false);
});
test("a message that fits goes to the end", () => {
  expect(lands(500, 200)).toBe(false);
  expect(lands(750, 600)).toBe(false);
  expect(lands(750, 601)).toBe(true);
});
