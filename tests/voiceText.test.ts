import { expect, test } from "vitest";
import { spokenWords } from "@/matrix/events";
import { timedWords } from "@/matrix/messages";

const words = [{ text: "Running", start: 0.123456, end: 0.61 }, { text: "late", start: 0.7, end: 1.0049 }, { text: "!", start: 1.0049, end: 1.1, join: true }];
const voice = (extra: object, body = "Running late!") => ({ msgtype: "m.audio", filename: "voice.m4a", body, "org.matrix.msc3245.voice": {}, ...extra });

test("the times of spoken words are whole numbers, which is all Matrix allows", () => {
  const sent = timedWords(words, "Running late!");
  const numbers: number[] = [];
  JSON.stringify(sent, (_k, v: unknown) => (typeof v === "number" && numbers.push(v), v));
  expect(numbers.length).toBeGreaterThan(5);
  expect(numbers.every(Number.isInteger)).toBe(true);
  expect(spokenWords(voice(sent))?.map((w) => w.text)).toEqual(["Running", "late", "!"]);
  expect(spokenWords(voice(sent))?.[0]?.start).toBeCloseTo(0.123);
});
test("changed text drops the times", () => {
  expect(timedWords(words, "Running late, sorry")).toEqual({});
  expect(spokenWords(voice(timedWords(words, "Running late!"), "Something else"))).toBeNull();
});
