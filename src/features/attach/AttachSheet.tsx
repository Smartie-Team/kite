import { tr } from "@/i18n";
import type { MatrixEvent } from "matrix-js-sdk";
import { useEffect, useMemo, useRef, useState } from "react";
import { getClient } from "@/matrix/client";
import { fileNameOf } from "@/matrix/events";
import type { Mention } from "@/matrix/format";
import { sendAgain, sendAttachments, type Attachment, type ComposeOptions } from "@/matrix/messages";
import { haptic, type FileSource } from "@/platform";
import { chooseMorePhotos, exportPhoto, openSystemSettings, photoAccess, photoAlbums, photoUrl, type LibraryAlbum, type LibraryItem, type PhotoAccess } from "@/platform/photos";
import { confirmDialog } from "@/ui/confirm";
import { useEvent, useModalFocus } from "@/ui/hooks";
import { Icon, type IconName } from "@/ui/Icon";
import { Button, IconButton, Row, Section, Spinner } from "@/ui/kit";
import { useRestingSheet } from "@/ui/restingSheet";
import { attempt, closeModal, openMenuFrom, toast, type MenuItem } from "@/ui/store";
import { fileSize, listTime, plural } from "@/ui/time";
import { CaptionBar, ScheduleDialog } from "../chat/AttachDialog";
import { albumRowHeight, albumRows } from "../chat/content";
import { useLibrary } from "./library";
import { PhotoEditor } from "./PhotoEditor";
import { PhotoGrid } from "./PhotoGrid";
import { PhotoPager } from "./PhotoPager";

const LIMIT = 100;
type Chosen = LibraryItem & { spoiler?: boolean };
/** A photo after cutting or drawing on it. */
export interface Edited { file: File; url: string; w: number; h: number }
export interface AttachTab { icon: IconName; label: string; run: () => void }

/**
 * What the paperclip opens on the iPhone, after Telegram's: the photo library in a sheet over the chat, the other things
 * to attach in a row below it. Once something is chosen, that row makes way for the caption and the send button.
 */
export function AttachSheet({ target, initialCaption, mentions, tabs, schedulable, onPick, onSent }: {
  target: ComposeOptions;
  initialCaption: string;
  mentions: Mention[];
  /** What else can be attached. Each closes the sheet and goes its own way. */
  tabs: AttachTab[];
  schedulable: boolean;
  /** Opens one of the system's own pickers. */
  onPick: (source: FileSource) => void;
  onSent: () => void;
}) {
  const sheet = useRef<HTMLDivElement>(null);
  const [access, setAccess] = useState<PhotoAccess>("unasked");
  const [page, setPage] = useState<"photos" | "chosen" | "files">("photos");
  /** The gallery opened from the files page: what is chosen goes out untouched. */
  const [asFiles, setAsFiles] = useState(false);
  const [album, setAlbum] = useState<LibraryAlbum | null>(null);
  const [albums, setAlbums] = useState<LibraryAlbum[]>([]);
  const [chosen, setChosen] = useState<Chosen[]>([]);
  const [again, setAgain] = useState<MatrixEvent[]>([]);
  const [caption, setCaption] = useState(initialCaption);
  const [preview, setPreview] = useState<number | null>(null);
  const [edited, setEdited] = useState<Map<string, Edited>>(new Map());
  const [editing, setEditing] = useState<LibraryItem | null>(null);
  /** What to send later, once a time is picked. */
  const [later, setLater] = useState<Chosen[] | null>(null);
  const visible = access === "all" || access === "some";
  const library = useLibrary(album?.id ?? "", visible);
  const places = useMemo(() => new Map(chosen.map((c, i) => [c.id, i + 1])), [chosen]);
  const count = chosen.length + again.length;

  useEffect(() => {
    const look = async (ask: boolean) => {
      const now = await photoAccess(ask).catch((): PhotoAccess => "none");
      setAccess(now);
      if (now === "all") setAlbums(await photoAlbums().catch(() => []));
    };
    void look(true);
    // Someone may come back from the Settings app with a different answer.
    const back = () => document.visibilityState === "visible" && void look(false);
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, []);
  // The last one taken away leaves nothing to preview.
  useEffect(() => {
    if (page === "chosen" && !chosen.length) setPage("photos");
  }, [page, chosen.length]);

  const leave = useEvent(() => {
    if (editing || later) return;
    if (!count) return closeModal();
    confirmDialog({ title: tr`Discard what you chose?`, confirm: tr`Discard`, danger: true, onConfirm: closeModal });
  });
  useModalFocus(sheet, leave);
  const resting = useRestingSheet(sheet, closeModal, () => {
    if (count) leave();
    return !count;
  });

  const toggle = useEvent((item: LibraryItem, on: boolean) => {
    if (on && chosen.length >= LIMIT) return toast(tr`You can send ${LIMIT} at a time`);
    haptic("selection");
    setChosen((s) => (on ? [...s.filter((c) => c.id !== item.id), item] : s.filter((c) => c.id !== item.id)));
  });
  const send = useEvent((items: Chosen[], files: boolean = asFiles, sendAt?: number) => {
    if (!items.length && !again.length) return;
    closeModal();
    onSent();
    haptic("light");
    const options = { ...target, mentions };
    if (again.length) return attempt(() => sendAgain(again, caption, options));
    void sendAttachments(items.map((item): Attachment => {
      const own = edited.get(item.id);
      return {
        id: crypto.randomUUID(),
        file: own?.file ?? new File([], item.video ? tr`Video` : tr`Photo`),
        as: files ? "file" : item.video ? "video" : "photo",
        previewUrl: files ? undefined : own?.url ?? photoUrl(item.id, 1000),
        spoiler: item.spoiler,
        load: own ? undefined : () => exportPhoto(item.id, files),
      };
    }), caption, { ...options, sendAt });
  });

  const hidden = chosen.length > 0 && chosen.every((c) => c.spoiler);
  const options = (e: React.MouseEvent) => openMenuFrom(e.currentTarget, [
    { label: chosen.length > 1 ? tr`Send as files` : tr`Send as a file`, icon: "file", onSelect: () => send(chosen, true) },
    { label: tr`Hide with a spoiler`, icon: "eye-off", checked: hidden, onSelect: () => setChosen((s) => s.map((c) => ({ ...c, spoiler: !hidden }))) },
  ]);
  const pickAlbum = (e: React.MouseEvent) => openMenuFrom(e.currentTarget, [
    { label: tr`Recents`, icon: "image", checked: !album, onSelect: () => setAlbum(null) },
    ...albums.map((a, i): MenuItem => ({ label: a.title, icon: "folder", separator: i === 0, checked: album?.id === a.id, onSelect: () => setAlbum(a) })),
  ]);
  const manage = (e: React.MouseEvent) => openMenuFrom(e.currentTarget, [
    { label: tr`Choose more photos`, icon: "plus", onSelect: chooseMorePhotos },
    { label: tr`Change in Settings`, icon: "settings", onSelect: openSystemSettings },
  ]);

  const title = page === "files" ? tr`Files` : page === "chosen" ? plural(chosen.length, chosen.every((c) => c.video) ? "video" : chosen.some((c) => c.video) ? "item" : "photo") : album?.title ?? tr`Recents`;
  const back = page === "chosen" ? () => setPage("photos") : asFiles && page === "photos" ? () => (setChosen([]), setAsFiles(false), setPage("files")) : null;
  const go = (to: "photos" | "files") => {
    setAsFiles(false);
    setPage(to);
  };
  const caption_ = (items: Chosen[]) => <CaptionBar value={caption} onChange={setCaption} count={count} onFocus={() => resting.expand()} onSend={() => send(items)} onLater={schedulable && !again.length ? () => setLater(items) : undefined} />;
  return (
    <>
      <div className="dialog-scrim" data-sheet onMouseDown={(e) => e.target === e.currentTarget && leave()}>
        <div ref={sheet} className="dialog sheet attach-sheet" role="dialog" aria-modal="true" aria-label={tr`Attach`} tabIndex={-1}>
          <div className="sheet-page">
            <header className="sheet-head">
              <IconButton icon={back ? "back" : "close"} size={back ? 26 : 22} label={back ? tr`Back` : tr`Close`} onClick={back ?? leave} />
              <h2>{page === "photos" && albums.length > 0 ? <button type="button" className="album-title" aria-label={tr`Album: ${title}`} onClick={pickAlbum}>{title}<Icon name="down" size={18} /></button> : title}</h2>
              <div className="sheet-action">
                {page === "photos" && chosen.length > 0 && <button type="button" className="chosen-count" aria-label={tr`Show the ${chosen.length} chosen`} onClick={() => setPage("chosen")}><Icon name="ok" size={17} /><b key={chosen.length}>{chosen.length}</b></button>}
                {page !== "files" && chosen.length > 0 && !asFiles && <IconButton icon="more" label={tr`Options`} onClick={options} />}
              </div>
            </header>
            {page === "files" ? <FilesPage chosen={again} onChoose={setAgain} onGallery={() => (setAgain([]), setAsFiles(true), setPage("photos"))} onFiles={() => onPick("files")} />
              : page === "chosen" ? <ChosenPage edited={edited} chosen={chosen} caption={caption} onChange={setChosen} />
              : (
                <>
                  {access === "some" && <div className="limited"><span>{tr`Kite sees only the photos you allowed.`}</span><button type="button" className="link" onClick={manage}>{tr`Manage`}</button></div>}
                  {visible ? <PhotoGrid key={album?.id ?? ""} library={library} edited={edited} chosen={places} onToggle={toggle} onCamera={!album && !asFiles ? () => onPick("camera") : undefined} onOpen={(i) => setPreview(i)} live={preview === null && !editing} />
                    : access === "none" ? (
                      <div className="no-access">
                        <Icon name="image" size={46} stroke={1.4} />
                        <h3>{tr`Your photos, right here`}</h3>
                        <p>{tr`Allow Kite to see your photos in the Settings app. You can also choose just one or two without that.`}</p>
                        <Button onClick={openSystemSettings}>{tr`Open Settings`}</Button>
                        <Button variant="plain" onClick={() => onPick("photos")}>{tr`Choose without access`}</Button>
                        <Button variant="plain" onClick={() => onPick("camera")}>{tr`Camera`}</Button>
                      </div>
                    ) : <div className="no-access"><Spinner /></div>}
                </>
              )}
            <div className="sheet-foot attach-foot" data-dock data-choosing={count > 0 || undefined}>
              <nav className="attach-tabs" aria-label={tr`Attach`} inert={count > 0}>
                <button type="button" aria-current={page !== "files" || undefined} onClick={() => go("photos")}><Icon name="image" size={24} /><span>{tr`Gallery`}</span></button>
                <button type="button" aria-current={page === "files" || undefined} onClick={() => go("files")}><Icon name="file" size={24} /><span>{tr`File`}</span></button>
                {tabs.map((t) => <button key={t.label} type="button" onClick={() => (closeModal(), t.run())}><Icon name={t.icon} size={24} /><span>{t.label}</span></button>)}
              </nav>
              <div className="attach-caption" inert={!count}>{caption_(chosen)}</div>
            </div>
          </div>
        </div>
      </div>
      {preview !== null && (
        <PhotoPager library={library} edited={edited} onEdit={setEditing} start={preview} chosen={places} onToggle={toggle} onClose={() => setPreview(null)}
          cellOf={(id) => {
            const cell = sheet.current?.querySelector(`.pick[data-id="${CSS.escape(id)}"]`);
            const list = cell?.closest(".photo-grid")?.getBoundingClientRect();
            const box = cell?.getBoundingClientRect();
            return cell && box && list && box.bottom > list.top && box.top < innerHeight ? cell : null;
          }}
          foot={(current) => <CaptionBar value={caption} onChange={setCaption} count={chosen.length} onSend={() => send(chosen.length || !current ? chosen : [current])} onLater={schedulable && current ? () => setLater(chosen.length ? chosen : [current]) : undefined} />} />
      )}
      {editing && <PhotoEditor load={async () => edited.get(editing.id)?.file ?? exportPhoto(editing.id, false)} onClose={() => setEditing(null)} onDone={(file, size) => {
        setEdited((m) => new Map(m).set(editing.id, { file, url: URL.createObjectURL(file), ...size }));
        // Nobody edits a photo they don't mean to send.
        if (!places.has(editing.id)) toggle(editing, true);
        setEditing(null);
      }} />}
      {later && <ScheduleDialog onClose={() => setLater(null)} onPick={(at) => Promise.resolve(send(later, asFiles, at))} />}
    </>
  );
}

/** What was chosen, laid out as the message will be. Hold one to move it. */
function ChosenPage({ chosen, edited, caption, onChange }: { edited: Map<string, Edited>; chosen: Chosen[]; caption: string; onChange: (next: Chosen[]) => void }) {
  const [held, setHeld] = useState<string | null>(null);
  const latest = useRef(chosen);
  latest.current = chosen;
  const root = useRef<HTMLDivElement>(null);
  const change = useEvent(onChange);
  useEffect(() => {
    const el = root.current!;
    let timer: ReturnType<typeof setTimeout>;
    let id: string | null = null;
    let from = { x: 0, y: 0 };
    const tile = (x: number, y: number) => document.elementsFromPoint(x, y).map((e) => (e as HTMLElement).closest<HTMLElement>("[data-tile-id]")).find(Boolean)?.dataset.tileId;
    const down = (e: TouchEvent) => {
      const t = e.touches[0]!;
      from = { x: t.clientX, y: t.clientY };
      clearTimeout(timer);
      if (e.touches.length > 1 || latest.current.length < 2) return;
      timer = setTimeout(() => {
        id = tile(from.x, from.y) ?? null;
        if (!id) return;
        haptic("medium");
        setHeld(id);
      }, 250);
    };
    const move = (e: TouchEvent) => {
      const t = e.touches[0]!;
      if (!id) return void (Math.hypot(t.clientX - from.x, t.clientY - from.y) > 8 && clearTimeout(timer));
      e.preventDefault();
      e.stopPropagation();
      const over = tile(t.clientX, t.clientY);
      if (!over || over === id) return;
      const next = latest.current.filter((c) => c.id !== id);
      const moved = latest.current.find((c) => c.id === id)!;
      const at = latest.current.findIndex((c) => c.id === over);
      next.splice(at, 0, moved);
      haptic("selection");
      change(next);
    };
    const up = () => {
      clearTimeout(timer);
      id = null;
      setHeld(null);
    };
    el.addEventListener("touchstart", down, { passive: true });
    el.addEventListener("touchmove", move, { passive: false });
    el.addEventListener("touchend", up);
    el.addEventListener("touchcancel", up);
    return () => {
      clearTimeout(timer);
      el.removeEventListener("touchstart", down);
      el.removeEventListener("touchmove", move);
      el.removeEventListener("touchend", up);
      el.removeEventListener("touchcancel", up);
    };
  }, []);
  const groups: Chosen[][] = [];
  for (let i = 0; i < chosen.length; i += 10) groups.push(chosen.slice(i, i + 10));
  let n = 0;
  return (
    <div className="sheet-body chosen-page" data-list ref={root}>
      {groups.map((g, k) => (
        <div key={k} className="chosen-bubble">
          <div className="album">
            {albumRows(g).filter((r) => r.length).map((row, r) => (
              <div key={r} className="album-row" style={{ height: albumRowHeight(row.length) }}>
                {row.map((c) => {
                  n += 1;
                  return (
                    <div key={c.id} className="chosen-tile" data-tile-id={c.id} data-held={held === c.id || undefined}>
                      <img src={edited.get(c.id)?.url ?? photoUrl(c.id, 600)} alt={`${c.video ? tr`Video` : tr`Photo`} ${n}`} data-spoiler={c.spoiler || undefined} draggable={false} />
                      <IconButton className="attach-drop" icon="close" size={16} label={tr`Remove ${n}`} onClick={() => onChange(chosen.filter((x) => x.id !== c.id))} />
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
          {k === groups.length - 1 && caption.trim() && <div className="caption">{caption}</div>}
        </div>
      ))}
      {chosen.length > 1 && <p className="attach-note">{tr`Hold a photo to move it.`}</p>}
    </div>
  );
}

/** Files from the phone, photos as files, and what was sent before. Those are on the server already, so they go out at once. */
function FilesPage({ chosen, onChoose, onGallery, onFiles }: { chosen: MatrixEvent[]; onChoose: (next: MatrixEvent[]) => void; onGallery: () => void; onFiles: () => void }) {
  const recent = useMemo(recentFiles, []);
  return (
    <div className="sheet-body files-page" data-list>
      <Section>
        <Row icon="image" title={tr`Choose from the gallery`} subtitle={tr`In full quality, as files`} onClick={onGallery} />
        <Row icon="folder" title={tr`Choose from Files`} onClick={onFiles} />
      </Section>
      {recent.length > 0 && (
        <Section title={tr`Recently sent`}>
          {recent.map((ev) => {
            const c = ev.getContent();
            const on = chosen.includes(ev);
            return <Row key={ev.getId()} icon="file" title={fileNameOf(c)} subtitle={`${fileSize(c.info?.size)}, ${listTime(ev.getTs())}`} pressed={on} value={<span className="choice-dot" data-on={on || undefined} />}
              onClick={() => (haptic("selection"), onChoose(on ? chosen.filter((x) => x !== ev) : [...chosen, ev]))} />;
          })}
        </Section>
      )}
    </div>
  );
}
function recentFiles(): MatrixEvent[] {
  const client = getClient();
  const me = client.getUserId();
  const found = new Map<string, MatrixEvent>();
  const mine = client.getRooms().flatMap((r) => r.getLiveTimeline().getEvents()).filter((e) => e.getSender() === me && !e.isRedacted() && !e.status && e.getContent().msgtype === "m.file");
  for (const ev of mine.sort((a, b) => b.getTs() - a.getTs())) {
    const c = ev.getContent();
    const key = `${fileNameOf(c)} ${c.info?.size}`;
    if ((c.url || c.file?.url) && !found.has(key)) found.set(key, ev);
  }
  return [...found.values()].slice(0, 20);
}
