/** Links to people, chats and messages. */

export const userLink = (userId: string) => `https://matrix.to/#/${encodeURIComponent(userId)}`;

export type MatrixLink = { type: "user"; userId: string } | { type: "room"; id: string; eventId?: string; via: string[] };
/** Understands matrix.to links, matrix: URIs and bare identifiers. */
export function parseMatrixLink(input: string): MatrixLink | null {
  const text = input.trim();
  let path: string | null = null;
  let query = "";
  const to = /^https?:\/\/matrix\.to\/#\/(.+)$/.exec(text);
  if (to) [path = null as never, query = ""] = splitQuery(to[1]!);
  else if (text.startsWith("matrix:")) {
    const [p, q] = splitQuery(text.slice(7));
    query = q;
    const parts = p.split("/");
    const sigil = { u: "@", user: "@", r: "#", room: "#", roomid: "!" }[parts[0] ?? ""];
    if (!sigil || !parts[1]) return null;
    path = sigil + parts[1] + (["e", "event"].includes(parts[2] ?? "") && parts[3] ? `/$${parts[3]}` : "");
  } else if (/^[@#!][^\s/]+(:[^\s/]+)?$/.test(text)) path = text;
  if (!path) return null;
  let segments: string[];
  try {
    segments = path.split("/").map(decodeURIComponent);
  } catch {
    return null;
  }
  const [id = "", eventId] = segments;
  const via = new URLSearchParams(query).getAll("via");
  if (id.startsWith("@") && id.includes(":")) return { type: "user", userId: id };
  if (id.startsWith("#") && id.includes(":")) return { type: "room", id, eventId, via };
  if (id.startsWith("!")) return { type: "room", id, eventId, via };
  return null;
}
function splitQuery(s: string): [string, string] {
  const i = s.indexOf("?");
  return i < 0 ? [s, ""] : [s.slice(0, i), s.slice(i + 1)];
}
