import { expect, test } from "vitest";
import { changeEnd, TextHistory } from "@/ui/textHistory";

test("goes back a burst of typing at a time, and forth again", () => {
  const h = new TextHistory("");
  h.note("a", 1000); h.note("ab", 1100); h.note("ab c", 3000);
  expect(h.undo()).toBe("ab");
  h.note("ab", 3100); // The field reports the restored text.
  expect(h.undo()).toBe("");
  expect(h.canUndo).toBe(false);
  expect(h.redo()).toBe("ab");
  expect(h.redo()).toBe("ab c");
  expect(h.canRedo).toBe(false);
});
test("typing after going back drops what was ahead", () => {
  const h = new TextHistory("x");
  h.note("xy", 1000);
  h.undo();
  h.note("xz", 1100);
  expect(h.canRedo).toBe(false);
  expect(h.undo()).toBe("x");
});
test("puts the cursor where the change ended", () => {
  expect(changeEnd("one three", "one two three")).toBe(7);
  expect(changeEnd("abc", "ab")).toBe(2);
});
