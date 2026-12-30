import { tr } from "@/i18n";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { Room } from "matrix-js-sdk";
import { useClient } from "@/matrix/client";
import { useGlobalTick } from "@/matrix/hub";
import { sourceOf, useMedia } from "@/matrix/media";
import { availablePacks, createSticker, removeFromPersonalPack, savedGifs, type PackImage, type SavedGif } from "@/matrix/stickers";
import { rememberEmoji, useSettings } from "@/settings";
import { confirmDialog } from "@/ui/confirm";
import { useAsync } from "@/ui/hooks";
import { Icon, type IconName } from "@/ui/Icon";
import { Empty, SearchField, Spinner } from "@/ui/kit";
import { pickFiles, picksFiles } from "@/platform";
import { Pager, TabMark } from "@/ui/Pager";
import { attempt } from "@/ui/store";

interface RawEmoji {
  unicode: string;
  label: string;
  tags?: string[];
  group?: number;
  order?: number;
  skins?: RawEmoji[];
}
export interface EmojiEntry {
  char: string;
  label: string;
  search: string;
  group: number;
  codes: string[];
}
const GROUPS: { id: number; name: string; icon: string }[] = [
  { id: 0, name: tr`Smileys & emotion`, icon: "😀" },
  { id: 1, name: tr`People & body`, icon: "👋" },
  { id: 3, name: tr`Animals & nature`, icon: "🐻" },
  { id: 4, name: tr`Food & drink`, icon: "🍔" },
  { id: 5, name: tr`Travel & places`, icon: "✈️" },
  { id: 6, name: tr`Activities`, icon: "⚽" },
  { id: 7, name: tr`Objects`, icon: "💡" },
  { id: 8, name: tr`Symbols`, icon: "❤️" },
  { id: 9, name: tr`Flags`, icon: "🏳️" },
];
/** Emoji 17 and later. Phones and browsers in use today draw these as empty boxes. */
const NOT_IN_FONTS_YET = /[\u{1F6D8}\u{1F6D9}\u{1FA8A}-\u{1FA8E}\u{1FAC8}\u{1FACC}\u{1FACD}\u{1FADD}\u{1FAEA}\u{1FAEB}\u{1FAEF}\u{1FAF9}\u{1FAFA}]/u;
let loaded: Promise<EmojiEntry[]> | null = null;
export function loadEmoji(): Promise<EmojiEntry[]> {
  loaded ??= Promise.all([import("emojibase-data/en/compact.json"), import("emojibase-data/en/shortcodes/emojibase.json")]).then(([data, codes]) => {
    const byHex = codes.default as Record<string, string | string[]>;
    return (data.default as (RawEmoji & { hexcode: string })[])
      .filter((e) => e.group !== undefined && e.group !== 2 && !NOT_IN_FONTS_YET.test(e.unicode))
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .map((e) => {
        const c = byHex[e.hexcode];
        const list = c ? (Array.isArray(c) ? c : [c]) : [];
        return { char: e.unicode, label: e.label, group: e.group!, codes: list, search: `${e.label} ${(e.tags ?? []).join(" ")} ${list.join(" ")}`.toLowerCase() };
      });
  });
  return loaded;
}
export function searchEmoji(all: EmojiEntry[], q: string, limit = 80): EmojiEntry[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = all.filter((e) => words.every((w) => e.search.includes(w)));
  const rank = (e: EmojiEntry) => (e.codes.some((c) => c === q) ? 0 : e.codes.some((c) => c.startsWith(q)) ? 1 : e.label.startsWith(q) ? 2 : 3);
  return hits.sort((a, b) => rank(a) - rank(b)).slice(0, limit);
}

export const EmojiPicker = memo(function EmojiPicker({ onPick, custom, onPickCustom }: { onPick: (char: string) => void; custom?: PackImage[]; onPickCustom?: (e: PackImage) => void }) {
  const { data } = useAsync(loadEmoji, []);
  const recent = useSettings((s) => s.recentEmoji);
  // Freeze while open so the grid doesn't reshuffle under the pointer.
  const [recentAtOpen] = useState(recent);
  const [q, setQ] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(-1);
  const groups = useMemo(() => GROUPS.map((g) => ({ ...g, list: (data ?? []).filter((e) => e.group === g.id) })), [data]);
  const pick = (char: string) => (rememberEmoji(char), onPick(char));
  const onScroll = () => {
    const top = scroller.current!.scrollTop + 60;
    let current = -1;
    scroller.current!.querySelectorAll<HTMLElement>("[data-group]").forEach((el) => el.offsetTop <= top && (current = Number(el.dataset.group)));
    setActive(current);
  };
  const grid = (list: { char: string; label: string }[]) => (
    <div className="emoji-grid">{list.map((e) => <button key={e.char} type="button" className="emoji" title={e.label} aria-label={e.label} onClick={() => pick(e.char)}>{e.char}</button>)}</div>
  );
  return (
    <div className="emoji-picker">
      <SearchField value={q} onChange={setQ} placeholder={tr`Search emoji`} />
      <div className="emoji-scroll" ref={scroller} onScroll={onScroll}>
        {!data ? <Spinner /> : q ? (
          searchEmoji(data, q).length ? grid(searchEmoji(data, q)) : <p className="muted center">{tr`No emoji found`}</p>
        ) : (
          <>
            <h4 data-group={-1}>{tr`Recently used`}</h4>
            {grid(recentAtOpen.filter((e) => !e.startsWith("mxc")).map((char) => ({ char, label: char })))}
            {custom && custom.length > 0 && onPickCustom && (
              <>
                <h4>{tr`Custom`}</h4>
                <div className="emoji-grid">{custom.map((e) => <button key={e.mxc} type="button" title={`:${e.shortcode}:`} onClick={() => onPickCustom(e)}><PackThumb img={e} size={30} /></button>)}</div>
              </>
            )}
            {groups.map((g) => <section key={g.id} className="emoji-group"><h4 data-group={g.id}>{g.name}</h4>{grid(g.list)}</section>)}
          </>
        )}
      </div>
      {!q && (
        <nav className="emoji-tabs" aria-label={tr`Emoji categories`}>
          {GROUPS.map((g) => <button key={g.id} type="button" className="emoji" aria-label={g.name} data-on={active === g.id || undefined} onClick={() => {
            const el = scroller.current?.querySelector<HTMLElement>(`[data-group="${g.id}"]`);
            if (el) scroller.current!.scrollTo({ top: el.offsetTop - 4 });
          }}>{g.icon}</button>)}
        </nav>
      )}
    </div>
  );
});

function PackThumb({ img, size }: { img: PackImage; size: number }) {
  const m = useMedia({ mxc: img.mxc }, { thumb: { w: size > 60 ? 256 : 96, h: size > 60 ? 256 : 96 } });
  return m.url ? <img src={m.url} alt={img.body} style={{ width: size, height: size, objectFit: "contain" }} draggable={false} /> : <span style={{ width: size, height: size }} className="skeleton" />;
}
function GifThumb({ gif, onClick, onRemove }: { gif: SavedGif; onClick: () => void; onRemove: () => void }) {
  const m = useMedia(sourceOf(gif), { mimetype: gif.info?.mimetype });
  return <button type="button" className="gif" onClick={onClick} onContextMenu={(e) => (e.preventDefault(), onRemove())}>{m.url ? <img src={m.url} alt={tr`GIF`} /> : <Spinner size={18} />}</button>;
}

const PANEL_TABS = ["emoji", "stickers", "gifs"] as const;
type PanelTab = (typeof PANEL_TABS)[number];
/** The panel behind the smiley button: emoji, stickers and saved GIFs. */
export function ExpressionPanel({ room, onEmoji, onCustomEmoji, onSticker, onGif, onRemoveGif }: {
  room: Room;
  onEmoji: (char: string) => void;
  onCustomEmoji: (e: PackImage) => void;
  onSticker: (e: PackImage) => void;
  onGif: (gif: SavedGif) => void;
  onRemoveGif: (gif: SavedGif) => void;
}) {
  const client = useClient();
  const tick = useGlobalTick();
  const [tab, setTab] = useState<PanelTab>("emoji");
  const strip = useRef<HTMLElement>(null);
  const packs = useMemo(() => availablePacks(client, room), [tick, room]);
  const gifs = savedGifs(client);
  const custom = useMemo(() => packs.flatMap((p) => p.images.filter((i) => i.emoji)), [packs]);
  const stickerPacks = packs.map((p) => ({ ...p, images: p.images.filter((i) => i.sticker) })).filter((p) => p.images.length);
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => void loadEmoji(), []);
  const upload = (f: File | undefined) =>
    f && attempt(async () => {
      setBusy(true);
      try {
        await createSticker(f, "sticker");
      } finally {
        setBusy(false);
      }
    }, tr`Added to your stickers`);
  const tabs: [PanelTab, string, IconName][] = [["emoji", tr`Emoji`, "smile"], ["stickers", tr`Stickers`, "sticker"], ["gifs", tr`GIFs`, "image"]];
  return (
    <div className="expression-panel" onMouseDown={(e) => (e.target as HTMLElement).tagName !== "INPUT" && e.preventDefault()}>
      <Pager ids={PANEL_TABS} current={tab} onChange={setTab} strip={strip} keep page={(id) =>
        id === "emoji" ? <EmojiPicker onPick={onEmoji} custom={custom} onPickCustom={onCustomEmoji} />
      : id === "stickers" ? (
        <div className="sticker-scroll">
          <div className="sticker-head"><h4>{tr`My stickers`}</h4><button type="button" className="link" disabled={busy} onClick={() => (picksFiles ? attempt(async () => upload((await pickFiles("photos"))[0])) : file.current?.click())}>{busy ? tr`Adding…` : tr`Add from photo`}</button></div>
          <input ref={file} type="file" accept="image/*" hidden onChange={(e) => (upload(e.target.files?.[0]), (e.target.value = ""))} />
          {!stickerPacks.length && <Empty icon="sticker" title={tr`No stickers yet`}>{tr`Turn a photo into a sticker, or save one from a chat.`}</Empty>}
          {stickerPacks.map((p) => (
            <section key={p.id}>
              {p.id !== "personal" && <h4>{p.name}</h4>}
              <div className="sticker-grid">
                {p.images.map((i) => (
                  <button key={i.shortcode} type="button" aria-label={i.body} onClick={() => onSticker(i)}
                    onContextMenu={(e) => { e.preventDefault(); if (p.id === "personal") confirmDialog({ title: tr`Remove sticker?`, confirm: tr`Remove`, danger: true, onConfirm: () => removeFromPersonalPack(i.shortcode) }); }}>
                    <PackThumb img={i} size={72} />
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
      ) : (
        <div className="sticker-scroll">
          {gifs.length ? <div className="gif-grid">{gifs.map((g) => <GifThumb key={g.file?.url ?? g.url} gif={g} onClick={() => onGif(g)} onRemove={() => onRemoveGif(g)} />)}</div>
            : <Empty icon="image" title={tr`No saved GIFs`}>{tr`Open the menu on any GIF in a chat and choose Save GIF.`}</Empty>}
        </div>
      )} />
      <nav ref={strip} className="panel-tabs" role="tablist">
        <TabMark />
        {tabs.map(([id, label, icon]) => <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}><Icon name={icon} size={18} />{label}</button>)}
      </nav>
    </div>
  );
}
