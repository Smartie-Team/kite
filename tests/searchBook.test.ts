import { describe, expect, it } from "vitest";
import { addNewest, addOlder, emptyBook, find, hasWords, remove, take, textOf, wordsOf, type Seen } from "@/matrix/searchBook";

const say = (n: number, text: string, more: Partial<Seen> = {}): Seen => ({ id: `$${n}`, ts: n, by: "@ann", text, ...more });
const texts = (book: ReturnType<typeof emptyBook>, q: string) => find(book, wordsOf(q)).map(textOf);
const run = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => ({ id: `$${from - i}`, ts: from - i }));

describe("what is found", () => {
  it("has every word, in any order, whatever the case", () => {
    expect(hasWords("Зустріч біля Маяка о дев'ятій", wordsOf("маяк зустріч"))).toBe(true);
    expect(hasWords("Meet me by the lighthouse", wordsOf("lighthouse nine"))).toBe(false);
    expect(hasWords("anything", wordsOf("  "))).toBe(false);
  });
  it("is what a message says now, not what it said before", () => {
    const book = emptyBook();
    take(book, [say(9, "Meet at the harbour", { edits: "$1" }), say(8, "Meet at the station", { edits: "$1" }), say(1, "Meet at the lighthouse")]);
    expect(texts(book, "meet")).toEqual(["Meet at the harbour"]);
    expect(texts(book, "lighthouse")).toEqual([]);
  });
  it("finds the edit also when the message is read much later", () => {
    const book = emptyBook();
    take(book, [say(9, "harbour", { edits: "$1" })]);
    take(book, [say(1, "lighthouse")]);
    expect(texts(book, "harbour")).toEqual(["harbour"]);
  });
  it("doesn't let anyone put words into someone else's mouth", () => {
    const book = emptyBook();
    take(book, [say(9, "I owe you money", { edits: "$1", by: "@eve" }), say(1, "Good morning")]);
    take(book, [say(10, "I owe you money", { edits: "$1", by: "@eve" })]);
    expect(texts(book, "money")).toEqual([]);
    expect(texts(book, "morning")).toEqual(["Good morning"]);
  });
});

describe("what was deleted", () => {
  it("leaves no word behind, also not in an edit", () => {
    const book = emptyBook();
    take(book, [say(9, "second secret", { edits: "$1" }), say(5, "third secret", { edits: "$0" }), say(1, "first secret")]);
    take(book, [{ id: "$10", ts: 10, by: "@ann", removes: "$1" }, { id: "$11", ts: 11, by: "@ann", removes: "$0" }]);
    expect(JSON.stringify(book)).not.toContain("secret");
  });
  it("leaves no edit behind when the message turns out to be deleted much later", () => {
    const book = emptyBook();
    take(book, [say(9, "secret", { edits: "$1" })]);
    take(book, [{ id: "$1", ts: 1, by: "@ann", removes: "$1" }]);
    expect(JSON.stringify(book)).not.toContain("secret");
  });
  it("doesn't wait for a key any more", () => {
    const book = emptyBook();
    book.locked = [{ event_id: "$1" }, { event_id: "$2" }];
    take(book, [{ id: "$10", ts: 10, by: "@ann", removes: "$1" }]);
    expect(book.locked).toEqual([{ event_id: "$2" }]);
  });
  it("brings back what was there before a deleted edit", () => {
    const book = emptyBook();
    take(book, [say(9, "harbour", { edits: "$1" }), say(1, "lighthouse")]);
    expect(remove(book, "$9")).toBe(true);
    expect(texts(book, "lighthouse")).toEqual(["lighthouse"]);
    expect(remove(book, "$9")).toBe(false);
  });
});

describe("how far it has read", () => {
  it("goes on from where it was", () => {
    const book = emptyBook();
    addNewest(book, run(20, 11), "a");
    addOlder(book, run(10, 5), "b");
    expect(book).toMatchObject({ top: "$20", from: "b", back: 5, last: "$5" });
    addNewest(book, run(25, 15), "new");
    expect(book).toMatchObject({ top: "$25", from: "b", back: 5, below: [] });
    addOlder(book, run(4, 1), null);
    expect(book).toMatchObject({ from: null, back: -Infinity });
  });
  it("fills a gap first, and says so until then", () => {
    const book = emptyBook();
    addNewest(book, run(20, 11), "old");
    addNewest(book, run(90, 81), "new");
    expect(book).toMatchObject({ top: "$90", from: "new", back: 81 });
    addOlder(book, run(80, 41), "between");
    expect(book).toMatchObject({ from: "between", back: 41 });
    addOlder(book, run(40, 15), "in the middle of the old part");
    expect(book).toMatchObject({ from: "old", back: 11, last: "$11", below: [] });
  });
  it("gets over two gaps, also when one answer covers all that was read between them", () => {
    const book = emptyBook();
    addNewest(book, run(10, 5), "first");
    addNewest(book, run(30, 28), "second");
    addNewest(book, run(60, 55), "third");
    addOlder(book, run(54, 20), "on");
    expect(book).toMatchObject({ from: "on", back: 20 });
    addOlder(book, run(19, 8), "x");
    expect(book).toMatchObject({ from: "first", back: 5, below: [] });
  });
});
