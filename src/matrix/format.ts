/** Markdown in, safe HTML out. All HTML shown in the app goes through sanitizeHtml. */
import { tr } from "@/i18n";
import DOMPurify from "dompurify";
import { Marked, type TokenizerAndRendererExtension } from "marked";
import { parseMatrixLink, userLink } from "./links";

const spoiler: TokenizerAndRendererExtension = {
  name: "spoiler",
  level: "inline",
  start: (src) => src.indexOf("||"),
  tokenizer(src) {
    const m = /^\|\|(?=\S)([\s\S]*?\S)\|\|/.exec(src);
    return m ? { type: "spoiler", raw: m[0], tokens: this.lexer.inlineTokens(m[1]!) } : undefined;
  },
  renderer(token) {
    return `<span data-mx-spoiler>${this.parser.parseInline(token.tokens ?? [])}</span>`;
  },
};

const md = new Marked({ gfm: true, breaks: true });
md.use({
  extensions: [spoiler],
  // Typed HTML is text, not markup.
  tokenizer: { html: () => undefined, tag: () => undefined },
});

export const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export interface Mention {
  userId: string;
  name: string;
}
export interface CustomEmoji {
  shortcode: string;
  mxc: string;
}
export interface FormattedText {
  body: string;
  html?: string;
  userIds: string[];
  room: boolean;
}

/** Converts composer text to Matrix message content. HTML is only included when it adds something. */
export function formatMessage(text: string, mentions: Mention[] = [], emoji: CustomEmoji[] = []): FormattedText {
  const body = text.trim();
  // Placeholders survive markdown parsing untouched and are swapped for real markup afterwards.
  const slots: string[] = [];
  const slot = (html: string) => `\uE000${slots.push(html) - 1}\uE001`;
  let source = body;
  const userIds = new Set<string>();
  for (const m of [...mentions].sort((a, b) => b.name.length - a.name.length)) {
    const tag = `@${m.name}`;
    if (!source.includes(tag)) continue;
    userIds.add(m.userId);
    source = source.split(tag).join(slot(`<a href="${userLink(m.userId)}">${escapeHtml(m.name)}</a>`));
  }
  for (const e of emoji) {
    const code = `:${e.shortcode}:`;
    if (!source.includes(code)) continue;
    source = source.split(code).join(
      slot(`<img data-mx-emoticon src="${escapeHtml(e.mxc)}" alt="${escapeHtml(code)}" title="${escapeHtml(code)}" height="32">`),
    );
  }
  let html = (md.parse(source, { async: false }) as string).trim();
  const single = /^<p>([\s\S]*)<\/p>$/.exec(html);
  if (single && !single[1]!.includes("<p>")) html = single[1]!;
  html = html.replace(/\uE000(\d+)\uE001/g, (_m, i: string) => slots[Number(i)] ?? "");
  const plain = escapeHtml(body).replace(/\n/g, "<br>");
  // Autolinked URLs are the receiver's job, so they don't justify sending HTML.
  const meaningful = html.replace(/<a href="([^"]+)">\1<\/a>/g, "$1") !== plain;
  return { body, html: meaningful ? html : undefined, userIds: [...userIds], room: /(^|\s)@room\b/.test(body) };
}

const ALLOWED_TAGS = [
  "del", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "p", "a", "ul", "ol", "sup", "sub", "li", "b", "i", "u",
  "strong", "em", "s", "code", "hr", "br", "div", "table", "thead", "tbody", "tr", "th", "td", "caption", "pre",
  "span", "img", "details", "summary",
];
const purifier = DOMPurify(window);
purifier.addHook("afterSanitizeAttributes", (node) => {
  const el = node as Element;
  if (el.tagName === "A") {
    const href = el.getAttribute("href") ?? "";
    if (!/^(https?|mailto|tel|matrix|geo):/i.test(href)) el.removeAttribute("href");
    el.setAttribute("rel", "noopener noreferrer");
    el.setAttribute("target", "_blank");
    const link = parseMatrixLink(href);
    if (link?.type === "user") {
      el.className = "mention";
      el.setAttribute("data-user", link.userId);
    }
  } else if (el.tagName === "IMG") {
    // Remote images would leak the reader's IP address, so only server-hosted media is kept.
    const src = el.getAttribute("src") ?? "";
    el.removeAttribute("src");
    if (src.startsWith("mxc://")) {
      el.setAttribute("data-mxc", src);
      el.className = el.hasAttribute("data-mx-emoticon") ? "custom-emoji" : "inline-image";
    } else el.remove();
  } else if (el.tagName === "SPAN" && el.hasAttribute("data-mx-spoiler")) {
    el.className = "spoiler";
    el.setAttribute("role", "button");
    el.setAttribute("tabindex", "0");
    el.setAttribute("aria-label", tr`Hidden text. Activate to reveal.`);
  } else if (el.tagName === "CODE") {
    const lang = [...el.classList].find((c) => c.startsWith("language-"));
    el.className = lang ?? "";
  } else if (el.hasAttribute("class")) el.removeAttribute("class");
});

export function sanitizeHtml(html: string): string {
  return purifier.sanitize(html, {
    ALLOWED_TAGS,
    ALLOWED_ATTR: ["href", "src", "alt", "title", "height", "width", "class", "start", "data-mx-spoiler", "data-mx-emoticon", "colspan", "rowspan"],
    ALLOWED_URI_REGEXP: /^(?:https?|mailto|tel|matrix|geo|mxc):/i,
    ALLOW_DATA_ATTR: false,
    FORBID_CONTENTS: ["mx-reply", "script", "style", "title"],
  });
}

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"'`]+|\bmatrix:[^\s<>"']+|(?<![\w/])[@#][\w.\-=/+]+:[a-z0-9.-]+(?::\d+)?/gi;
const TRAILING = /[.,;:!?'")\]}*_]+$/;

/** Splits plain text around URLs and Matrix identifiers. */
export function findLinks(text: string): { start: number; end: number; href: string }[] {
  const out: { start: number; end: number; href: string }[] = [];
  for (const m of text.matchAll(URL_RE)) {
    let raw = m[0];
    const trail = TRAILING.exec(raw)?.[0] ?? "";
    if (trail) {
      let cut = trail;
      // Keep a closing bracket that belongs to the URL, as in Wikipedia links.
      if (cut.startsWith(")") && raw.slice(0, -trail.length).includes("(")) cut = cut.slice(1);
      raw = raw.slice(0, raw.length - cut.length);
    }
    const href = raw.startsWith("www.") ? `https://${raw}`
      : /^[@#]/.test(raw) ? `https://matrix.to/#/${encodeURIComponent(raw)}`
      : raw;
    out.push({ start: m.index, end: m.index + raw.length, href });
  }
  return out;
}

function linkifyText(text: string): string {
  let html = "";
  let pos = 0;
  for (const l of findLinks(text)) {
    html += escapeHtml(text.slice(pos, l.start)) + `<a href="${escapeHtml(l.href)}">${escapeHtml(text.slice(l.start, l.end))}</a>`;
    pos = l.end;
  }
  return html + escapeHtml(text.slice(pos));
}

function linkifyHtml(html: string): string {
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  const walker = document.createTreeWalker(tpl.content, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) {
    const n = walker.currentNode as Text;
    if (!n.parentElement?.closest("a, code, pre")) nodes.push(n);
  }
  for (const n of nodes) {
    if (!findLinks(n.data).length) continue;
    const frag = document.createElement("template");
    frag.innerHTML = linkifyText(n.data);
    n.replaceWith(frag.content);
  }
  return tpl.innerHTML;
}

/** True when a web link's text doesn't show where it really goes, which phishing relies on. */
export function hidesAddress(text: string, href: string): boolean {
  const address = (s: string) => {
    try {
      return new URL(s).href.replace(/\/$/, "");
    } catch {
      return null;
    }
  };
  const real = address(href);
  if (!real || !/^https?:/.test(real)) return false;
  const shown = text.trim();
  return address(shown) !== real && address(`https://${shown}`) !== real && address(`http://${shown}`) !== real;
}

/** How to call people in a message, and who it's for. */
export interface People {
  nameOf: (userId: string) => string;
  mentioned: string[];
  everyone: boolean;
}
/**
 * Apps write mentions in many ways: a link with the name, the name with the sign, the whole address, or only words
 * next to a list of people. Here they all look the same, whoever sent them.
 */
function drawMentions(html: string, p: People): string {
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  for (const a of tpl.content.querySelectorAll<HTMLElement>("a[data-user]")) a.textContent = `@${p.nameOf(a.dataset.user!)}`;
  const known = new Map(p.mentioned.map((id) => [`@${p.nameOf(id)}`, id]));
  const words = [...known.keys(), ...(p.everyone ? ["@room"] : [])].filter((w) => w.length > 1).sort((a, b) => b.length - a.length);
  if (words.length) {
    const re = new RegExp(`(?<![\\w/@])(?:${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![\\p{L}\\p{N}_])`, "gu");
    const walker = document.createTreeWalker(tpl.content, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    while (walker.nextNode()) if (!walker.currentNode.parentElement?.closest("a, code, pre")) nodes.push(walker.currentNode as Text);
    for (const n of nodes) {
      let at = 0;
      const parts: Node[] = [];
      for (const m of n.data.matchAll(re)) {
        const id = known.get(m[0]);
        const el = document.createElement(id ? "a" : "span");
        el.className = "mention";
        el.textContent = m[0];
        if (id) for (const [k, v] of [["href", userLink(id)], ["data-user", id], ["rel", "noopener noreferrer"], ["target", "_blank"]] as const) el.setAttribute(k, v);
        parts.push(document.createTextNode(n.data.slice(at, m.index)), el);
        at = m.index + m[0].length;
      }
      if (at) n.replaceWith(...parts, document.createTextNode(n.data.slice(at)));
    }
  }
  return tpl.innerHTML;
}

/** HTML ready for display, from a message's content. */
export function renderBody(content: { body?: unknown; format?: unknown; formatted_body?: unknown }, stripReply: (s: string) => string, people?: People): string {
  const html = bodyHtml(content, stripReply);
  return people ? drawMentions(html, people) : html;
}
function bodyHtml(content: { body?: unknown; format?: unknown; formatted_body?: unknown }, stripReply: (s: string) => string): string {
  if (content.format === "org.matrix.custom.html" && typeof content.formatted_body === "string") {
    const withoutReply = content.formatted_body.replace(/<mx-reply>[\s\S]*?<\/mx-reply>/gi, "");
    // Sanitize again after linkify: it writes attributes, and the hook adds link attributes.
    return sanitizeHtml(linkifyHtml(sanitizeHtmlKeepMxc(withoutReply)));
  }
  const body = typeof content.body === "string" ? stripReply(content.body) : "";
  return sanitizeHtml(linkifyText(body).replace(/\n/g, "<br>"));
}
/** First pass strips dangerous markup but leaves mxc sources for the final pass to rewrite. */
function sanitizeHtmlKeepMxc(html: string): string {
  return DOMPurifyPlain.sanitize(html, {
    ALLOWED_TAGS,
    ALLOWED_ATTR: ["href", "src", "alt", "title", "height", "width", "class", "start", "data-mx-spoiler", "data-mx-emoticon", "colspan", "rowspan"],
    ALLOWED_URI_REGEXP: /^(?:https?|mailto|tel|matrix|geo|mxc):/i,
    ALLOW_DATA_ATTR: false,
  });
}
const DOMPurifyPlain = DOMPurify(window);

export function firstUrl(content: { body?: unknown }): string | null {
  if (typeof content.body !== "string") return null;
  const hit = findLinks(content.body).find((l) => /^https?:/.test(l.href) && !l.href.includes("matrix.to/#/"));
  return hit?.href ?? null;
}

const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|\p{Regional_Indicator}|\u200d|\ufe0f)+$/u;
/** Number of emoji if the text is nothing but 1-6 emoji, else 0. */
export function jumboEmojiCount(text: string): number {
  const t = text.replace(/\s/g, "");
  if (!t || t.length > 60 || !EMOJI_ONLY.test(t) || /^[\d#*]+$/.test(t)) return 0;
  const n = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(t)].length;
  return n <= 6 ? n : 0;
}
