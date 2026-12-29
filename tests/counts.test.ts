import { expect, test } from "vitest";
import { whoseCount } from "@/matrix/counts";

const now = 1_000_000;
const quiet = { n: 0, changedAt: 0 };

test("a push that only brings a number belongs to the other account, unless this one's number has just changed to it", () => {
  // Read elsewhere: the other account had 3 left, and this one had nothing to read.
  expect(whoseCount(0, quiet, { "@b:x": 3 }, now)).toBe("@b:x");
  // This account went from 2 to 0 a moment ago. The push is about that, and the other's 3 stay.
  expect(whoseCount(0, { n: 0, changedAt: now - 5000 }, { "@b:x": 3 }, now)).toBeNull();
  expect(whoseCount(2, { n: 5, changedAt: now - 5000 }, { "@b:x": 3 }, now)).toBe("@b:x");
});
test("nobody guesses between several accounts, and a number never grows this way", () => {
  expect(whoseCount(0, quiet, { "@b:x": 3, "@c:x": 1 }, now)).toBeNull();
  expect(whoseCount(4, quiet, { "@b:x": 3 }, now)).toBeNull();
  expect(whoseCount(0, quiet, {}, now)).toBeNull();
});
