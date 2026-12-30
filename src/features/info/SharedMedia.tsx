import { tr } from "@/i18n";
import type { MatrixEvent, Room } from "matrix-js-sdk";
import { useEffect, useRef, useState } from "react";
import { findLinks } from "@/matrix/format";
import { isMessageLike, isVoice, isRoundVideo, memberName, rawBody } from "@/matrix/events";
import { piecesOf, wholeOf } from "@/matrix/gallery";
import { useHistory } from "@/matrix/history";
import { sourceOf, thumbOf, useMedia } from "@/matrix/media";
import { openExternal } from "@/platform";
import { useInView } from "@/ui/hooks";
import { Icon } from "@/ui/Icon";
import { Row, Spinner } from "@/ui/kit";
import { Pager, TabMark } from "@/ui/Pager";
import { openMenu, useUi } from "@/ui/store";
import { duration, fullTime } from "@/ui/time";
import { AudioBody, FileBody } from "../chat/content";
import { openMessage } from "../chat/navigate";

const type = (e: MatrixEvent) => String(e.getContent().msgtype);
const TABS = [
  { id: "media", label: tr`Media`, test: (e: MatrixEvent) => ["m.image", "m.video"].includes(type(e)) && !isRoundVideo(e.getContent()) },
  { id: "files", label: tr`Files`, test: (e: MatrixEvent) => type(e) === "m.file" },
  { id: "links", label: tr`Links`, test: (e: MatrixEvent) => ["m.text", "m.notice"].includes(type(e)) && findLinks(rawBody(e.getContent())).length > 0 },
  { id: "music", label: tr`Music`, test: (e: MatrixEvent) => type(e) === "m.audio" && !isVoice(e.getContent()) },
  { id: "voice", label: tr`Voice`, test: (e: MatrixEvent) => type(e) === "m.audio" && isVoice(e.getContent()) },
] as const;

export function SharedMedia({ room }: { room: Room }) {
  const [tab, setTab] = useState<(typeof TABS)[number]>(TABS[0]);
  const { events, read, loading, done, loadMore } = useHistory(room, (e) => isMessageLike(e) && piecesOf(e).some(tab.test), [tab.id], 30);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!end.current || done) return;
    const o = new IntersectionObserver(([e]) => e?.isIntersecting && loadMore(), { rootMargin: "300px" });
    o.observe(end.current);
    return () => o.disconnect();
  }, [events.length, done, loading]);
  const show = (e: MatrixEvent) => void openMessage(room.roomId, wholeOf(e).getId()!);
  const menu = (e: MatrixEvent) => (ev: React.MouseEvent) => {
    ev.preventDefault();
    openMenu([{ label: tr`Show in chat`, icon: "chat", onSelect: () => show(e) }, { label: tr`Forward`, icon: "forward", onSelect: () => useUi.setState({ forwarding: [e] }) }], { x: ev.clientX, y: ev.clientY });
  };
  const strip = useRef<HTMLDivElement>(null);
  const page = (id: string) => {
    const t = TABS.find((x) => x.id === id)!;
    // The page next to this one shows what's known already. More is read once it's open.
    // The newest comes first, and so does the last photo of an album.
    const list = (t === tab ? events : read.filter((e) => !e.isRedacted() && isMessageLike(e))).flatMap((e) => piecesOf(e).filter(t.test).reverse());
    if (id === "media") return <div className="media-grid">{list.map((e) => <Thumb key={e.getId()} ev={e} onMenu={menu(e)} onOpen={() => useUi.setState({ viewer: { roomId: room.roomId, eventId: e.getId()!, events: [...list].reverse() } })} />)}</div>;
    return (
      <div className="shared-list">
        {list.map((e) => id === "links" ? (
          findLinks(rawBody(e.getContent())).map((l, i) => <Row key={`${e.getId()}-${i}`} icon="link" tile="var(--accent)" title={hostOf(l.href)} subtitle={l.href} onClick={() => void openExternal(l.href)} onMenu={(at) => openMenu([{ label: tr`Show in chat`, icon: "chat", onSelect: () => show(e) }], at)} />)
        ) : (
          <div key={e.getId()} className="shared-item" onContextMenu={menu(e)}>
            {id === "files" ? <FileBody ev={e} /> : <AudioBody ev={e} />}
            <button type="button" className="shared-from" onClick={() => show(e)}>{memberName(room, e.getSender())} · {fullTime(e.getTs())}</button>
          </div>
        ))}
        {!list.length && done && <p className="muted center">{tr`Nothing here yet`}</p>}
      </div>
    );
  };
  return (
    <section className="shared">
      <div ref={strip} className="shared-tabs" role="tablist"><TabMark />{TABS.map((t) => <button key={t.id} type="button" role="tab" aria-selected={t.id === tab.id} onClick={() => setTab(t)}>{t.label}</button>)}</div>
      <Pager ids={TABS.map((t) => t.id)} current={tab.id} onChange={(id) => setTab(TABS.find((t) => t.id === id)!)} page={page} strip={strip} flow />
      <div ref={end} className="center">{loading ? <Spinner size={22} /> : done && !events.length && tab.id === "media" ? <p className="muted">{tr`Nothing here yet`}</p> : null}</div>
    </section>
  );
}
const hostOf = (href: string) => {
  try {
    return new URL(href).hostname.replace(/^www\./, "");
  } catch {
    return href;
  }
};
function Thumb({ ev, onOpen, onMenu }: { ev: MatrixEvent; onOpen: () => void; onMenu: (e: React.MouseEvent) => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const seen = useInView(ref, "200px");
  const c = ev.getContent();
  const video = c.msgtype === "m.video";
  const source = thumbOf(c.info) ?? (video ? null : sourceOf(c));
  const media = useMedia(source, { enabled: seen, thumb: source?.mxc ? { w: 256, h: 256, crop: true } : undefined, mimetype: "image/jpeg" });
  return (
    <button ref={ref} type="button" onClick={onOpen} onContextMenu={onMenu} aria-label={video ? tr`Video` : tr`Photo`}>
      {media.url && <img src={media.url} alt="" />}
      {video && <span className="thumb-time">{c.info?.duration ? duration(c.info.duration) : <Icon name="play" size={14} />}</span>}
    </button>
  );
}
