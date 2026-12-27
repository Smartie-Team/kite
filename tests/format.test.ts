import { describe, expect, it } from "vitest";
import { findLinks, formatMessage, hidesAddress, jumboEmojiCount, renderBody, sanitizeHtml } from "@/matrix/format";
import { plainBody, stripReplyFallback } from "@/matrix/events";

describe("sanitizeHtml", () => {
  it.each([
    ["scripts", "<script>alert(1)</script>hi", "script"],
    ["event handlers", '<b onclick="alert(1)">hi</b>', "onclick"],
    ["javascript links", '<a href="javascript:alert(1)">x</a>', "javascript:"],
    ["remote images, which would leak the reader's address", '<img src="https://evil.example/pixel.png">', "evil.example"],
    ["inline styles", '<p style="position:fixed;inset:0">x</p>', "style"],
    ["iframes", '<iframe src="https://evil.example"></iframe>', "iframe"],
    ["svg payloads", '<svg><animate onbegin="alert(1)"/></svg>', "onbegin"],
  ])("removes %s", (_name, html, banned) => expect(sanitizeHtml(html)).not.toContain(banned));
  it("keeps formatting and opens links safely", () => {
    const out = sanitizeHtml('<strong>a</strong> <a href="https://example.org">b</a>');
    expect(out).toContain("<strong>a</strong>");
    expect(out).toContain('rel="noopener noreferrer"');
  });
});

describe("renderBody", () => {
  it("escapes plain text", () => expect(renderBody({ body: "<img src=x onerror=alert(1)>" }, (s) => s)).not.toContain("<img"));
  it("links addresses inside plain text", () => expect(renderBody({ body: "see https://example.org/a." }, (s) => s)).toContain('href="https://example.org/a"'));
  it("doesn't link inside code", () => expect(renderBody({ body: "", format: "org.matrix.custom.html", formatted_body: "<code>https://example.org</code>" }, (s) => s)).not.toContain("<a"));
  it("drops the reply fallback", () => expect(renderBody({ body: "x", format: "org.matrix.custom.html", formatted_body: "<mx-reply>old</mx-reply>new" }, (s) => s)).toBe("new"));
});

describe("formatMessage", () => {
  it("sends plain text without HTML", () => expect(formatMessage("hello there").html).toBeUndefined());
  it("turns markdown into HTML", () => expect(formatMessage("**hi**").html).toContain("<strong>hi</strong>"));
  it("supports spoilers", () => expect(formatMessage("||secret||").html).toContain("data-mx-spoiler"));
  it("doesn't pass typed HTML through", () => expect(formatMessage("**a** <script>x</script>").html).not.toContain("<script>"));
  it("lists mentioned people", () => {
    const m = formatMessage("hi @Ida ok", [{ userId: "@ida:hs", name: "Ida" }]);
    expect(m.userIds).toEqual(["@ida:hs"]);
    expect(m.html).toContain("matrix.to");
  });
  it("ignores mentions that were deleted from the text", () => expect(formatMessage("hi", [{ userId: "@ida:hs", name: "Ida" }]).userIds).toEqual([]));
});

describe("findLinks", () => {
  const hrefs = (s: string) => findLinks(s).map((l) => l.href);
  it("keeps brackets that belong to the address", () => expect(hrefs("https://en.wikipedia.org/wiki/A_(b)")).toEqual(["https://en.wikipedia.org/wiki/A_(b)"]));
  it("drops trailing punctuation", () => expect(hrefs("(https://example.org), ok")).toEqual(["https://example.org"]));
  it("links Matrix addresses", () => expect(hrefs("ask @ida:example.org")).toEqual(["https://matrix.to/#/%40ida%3Aexample.org"]));
});

describe("jumboEmojiCount", () => {
  it.each([["😀", 1], ["👨‍👩‍👧", 1], ["🔥🔥", 2], ["🇸🇰", 1], ["hi 😀", 0], ["12", 0], ["", 0]])("%s is %i", (s, n) => expect(jumboEmojiCount(s)).toBe(n));
});

it("strips the quoted lines older clients put before a reply", () => expect(stripReplyFallback("> <@a:b> old\n> more\n\nnew")).toBe("new"));

describe("plainBody", () => {
  const html = (formatted_body: string, body = "") => ({ body, format: "org.matrix.custom.html", formatted_body });
  it("shows words, not markdown", () => expect(plainBody(html("Hello <strong>Bob</strong>", "Hello **Bob**"))).toBe("Hello Bob"));
  it("keeps spoilers covered in previews", () => expect(plainBody(html('It was <span data-mx-spoiler>Ida</span>', "It was ||Ida||"))).toBe("It was ▒▒▒"));
  it("keeps lists readable", () => expect(plainBody(html("<ul><li>a</li><li>b</li></ul>"))).toBe("• a\n• b"));
});

it("sends a quoted part of a message as a block quote", () => {
  const f = formatMessage("> two words\n\nYes");
  expect(f.body).toBe("> two words\n\nYes");
  expect(f.html).toMatch(/<blockquote>\s*(<p>)?two words(<\/p>)?\s*<\/blockquote>\s*(<p>)?Yes/);
  expect(stripReplyFallback(f.body)).toBe(f.body);
});

describe("hidesAddress", () => {
  it("accepts text that shows the address", () => {
    expect(hidesAddress("https://example.org/a", "https://example.org/a")).toBe(false);
    expect(hidesAddress("example.org", "https://example.org/")).toBe(false);
    expect(hidesAddress("me@example.org", "mailto:me@example.org")).toBe(false);
  });
  it("flags text that names another place, or none", () => {
    expect(hidesAddress("https://bank.example", "https://evil.example/")).toBe(true);
    expect(hidesAddress("https://bank.example", "https://bank.example@evil.example/")).toBe(true);
    expect(hidesAddress("click here", "https://example.org/")).toBe(true);
  });
});
