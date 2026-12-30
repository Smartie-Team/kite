import { tr } from "@/i18n";
import type { MatrixEvent } from "matrix-js-sdk";
import { useEffect, useRef, useState } from "react";
import { useSound } from "@/audioSession";
import { getClient } from "@/matrix/client";
import { captionOf, fileNameOf, memberName } from "@/matrix/events";
import { wholeOf } from "@/matrix/gallery";
import { downloadBlob, sourceOf, thumbOf, useMedia } from "@/matrix/media";
import { saveFile } from "@/platform";
import { useEvent } from "@/ui/hooks";
import { Icon } from "@/ui/Icon";
import { Avatar, IconButton, ProgressRing } from "@/ui/kit";
import { attempt, useUi } from "@/ui/store";
import { fullTime } from "@/ui/time";
import { confirmDelete } from "../chat/actions";
import { openMessage } from "../chat/navigate";

const close = () => useUi.setState({ viewer: null });

export function Viewer() {
  const viewer = useUi((s) => s.viewer);
  if (!viewer) return null;
  return <ViewerScreen key={viewer.roomId} />;
}

function ViewerScreen() {
  const { roomId, eventId, events } = useUi((s) => s.viewer)!;
  const client = getClient();
  const room = client.getRoom(roomId)!;
  const [index, setIndex] = useState(() => Math.max(0, events.findIndex((e) => e.getId() === eventId)));
  const [chrome, setChrome] = useState(true);
  const root = useRef<HTMLDivElement>(null);
  const ev = events[index];
  const go = useEvent((d: number) => {
    const next = index + d;
    if (next >= 0 && next < events.length) setIndex(next);
  });
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    root.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      else if (e.key === "ArrowLeft") go(-1);
      else if (e.key === "ArrowRight") go(1);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      before?.focus?.({ preventScroll: true });
    };
  }, []);
  if (!ev) return null;
  const c = ev.getContent();
  const whole = wholeOf(ev);
  const caption = captionOf(c) ?? captionOf(whole.getContent());
  const name = memberName(room, ev.getSender());
  const canDelete = ev.getSender() === client.getUserId() || room.currentState.maySendRedactionForEvent(whole, client.getSafeUserId());
  const save = () => attempt(async () => saveFile(await downloadBlob(sourceOf(c)!, { mimetype: c.info?.mimetype }), fileNameOf(c)), tr`Saved`);
  return (
    <div ref={root} className="viewer" role="dialog" aria-modal="true" aria-label={tr`Media viewer`} tabIndex={-1} data-chrome={chrome || undefined}>
      <Stage key={ev.getId()} ev={ev} onTap={() => setChrome((v) => !v)} onSwipe={go} />
      <header>
        <button type="button" className="viewer-from" onClick={() => (close(), void openMessage(roomId, whole.getId()!))}>
          <Avatar id={ev.getSender()!} name={name} mxc={room.getMember(ev.getSender()!)?.getMxcAvatarUrl()} size={38} />
          <span><b>{name}</b><small>{fullTime(ev.getTs())}</small></span>
        </button>
        {events.length > 1 && <span className="viewer-count">{tr`${index + 1} of ${events.length}`}</span>}
        <IconButton icon="forward" label={tr`Forward`} onClick={() => (close(), useUi.setState({ forwarding: [ev] }))} />
        <IconButton icon="download" label={tr`Save`} onClick={save} />
        {canDelete && <IconButton icon="trash" label={tr`Delete`} onClick={() => (close(), confirmDelete([whole]))} />}
        <IconButton icon="close" label={tr`Close`} onClick={close} />
      </header>
      {index > 0 && <button type="button" className="viewer-nav prev" aria-label={tr`Previous`} onClick={() => go(-1)}><Icon name="back" size={34} /></button>}
      {index < events.length - 1 && <button type="button" className="viewer-nav next" aria-label={tr`Next`} onClick={() => go(1)}><Icon name="right" size={34} /></button>}
      {caption && <footer>{caption}</footer>}
    </div>
  );
}

/** One photo or video, with pinch, wheel and double-tap zoom, sideways swipe, and drag down to close. */
function Stage({ ev, onTap, onSwipe }: { ev: MatrixEvent; onTap: () => void; onSwipe: (d: number) => void }) {
  const c = ev.getContent();
  const isVideo = c.msgtype === "m.video";
  const thumb = useMedia(thumbOf(c.info), { mimetype: "image/jpeg" });
  const full = useMedia(sourceOf(c), { mimetype: c.info?.mimetype });
  const box = useRef<HTMLDivElement>(null);
  const t = useRef({ scale: 1, x: 0, y: 0 });
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ x: number; y: number; dist: number; scale: number; tx: number; ty: number; moved: boolean } | null>(null);
  const lastTap = useRef(0);
  const tapTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const paint = (animate = false) => {
    const el = box.current;
    if (!el) return;
    const { scale, x, y } = t.current;
    el.style.transition = animate ? "transform 0.22s ease" : "none";
    el.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    const root = el.closest<HTMLElement>(".viewer");
    if (root) root.style.setProperty("--fade", String(scale === 1 ? Math.max(0.3, 1 - Math.abs(y) / 500) : 1));
  };
  const zoomTo = (scale: number, cx: number, cy: number, animate: boolean) => {
    const next = Math.min(6, Math.max(1, scale));
    const k = next / t.current.scale;
    const ox = cx - innerWidth / 2;
    const oy = cy - innerHeight / 2;
    t.current = next === 1 ? { scale: 1, x: 0, y: 0 } : { scale: next, x: ox - (ox - t.current.x) * k, y: oy - (oy - t.current.y) * k };
    paint(animate);
  };
  const begin = () => {
    const p = [...pointers.current.values()];
    const [a, b] = p;
    if (!a) return (gesture.current = null);
    gesture.current = { x: b ? (a.x + b.x) / 2 : a.x, y: b ? (a.y + b.y) / 2 : a.y, dist: b ? Math.hypot(a.x - b.x, a.y - b.y) : 0, scale: t.current.scale, tx: t.current.x, ty: t.current.y, moved: gesture.current?.moved ?? false };
  };
  const onDown = (e: React.PointerEvent) => {
    if (isVideo && (e.target as HTMLElement).closest("video") && e.pointerType === "mouse") return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 1) gesture.current = null;
    begin();
  };
  const onMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId) || !gesture.current) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    const [a, b] = [...pointers.current.values()];
    const cx = b ? (a!.x + b.x) / 2 : a!.x;
    const cy = b ? (a!.y + b.y) / 2 : a!.y;
    if (Math.hypot(cx - g.x, cy - g.y) > 6 || b) g.moved = true;
    if (!g.moved) return;
    t.current = { scale: b && g.dist ? Math.min(6, Math.max(0.8, (g.scale * Math.hypot(a!.x - b.x, a!.y - b.y)) / g.dist)) : t.current.scale, x: g.tx + cx - g.x, y: g.ty + cy - g.y };
    paint();
  };
  const onUp = (e: React.PointerEvent) => {
    if (!pointers.current.delete(e.pointerId)) return;
    if (pointers.current.size) return begin();
    const g = gesture.current;
    const { scale, x, y } = t.current;
    if (g && !g.moved) {
      const now = Date.now();
      clearTimeout(tapTimer.current);
      if (now - lastTap.current < 280) {
        lastTap.current = 0;
        if (!isVideo) zoomTo(scale > 1 ? 1 : 2.5, e.clientX, e.clientY, true);
      } else {
        lastTap.current = now;
        const outside = e.target === e.currentTarget && e.pointerType === "mouse";
        tapTimer.current = setTimeout(outside ? close : onTap, outside ? 0 : 290);
      }
      return;
    }
    if (scale <= 1) {
      if (Math.abs(y) > 110 && Math.abs(y) > Math.abs(x)) return close();
      if (Math.abs(x) > 70 && Math.abs(x) > Math.abs(y)) onSwipe(x < 0 ? 1 : -1);
      t.current = { scale: 1, x: 0, y: 0 };
      paint(true);
    }
  };
  useEffect(() => () => clearTimeout(tapTimer.current), []);
  useSound(isVideo && !!full.url);
  const poster = thumb.url ?? undefined;
  return (
    <div className="viewer-stage" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onWheel={(e) => !isVideo && zoomTo(t.current.scale * Math.exp(-e.deltaY / (e.ctrlKey ? 80 : 400)), e.clientX, e.clientY, false)}>
      <div ref={box} className="viewer-media">
        {isVideo && full.url ? <video src={full.url} poster={poster} controls autoPlay playsInline /> : full.url || poster ? <img src={full.url ?? poster} alt={fileNameOf(c)} draggable={false} data-loading={!full.url || undefined} /> : null}
      </div>
      {!full.url && !full.error && <div className="viewer-progress"><ProgressRing value={full.progress} /></div>}
      {full.error && <p className="viewer-error">{full.error}</p>}
    </div>
  );
}
