import { tr } from "@/i18n";
import type { MatrixEvent } from "matrix-js-sdk";
import { useEffect, useState, type ReactNode } from "react";
import { useLocked } from "@/lock";
import { attachmentFrom, forwardMessages, sendAttachments, sendText } from "@/matrix/messages";
import { openSavedMessages, useChats } from "@/matrix/rooms";
import { useClient, useClientStore } from "@/matrix/client";
import { Icon } from "@/ui/Icon";
import { Avatar, Button, CheckMark, Row, SearchField, Section, TextArea, ToggleRow } from "@/ui/kit";
import { Sheet, SheetPage } from "@/ui/Sheet";
import { closeModal, errorText, openModal, toast, useUi } from "@/ui/store";
import { plural } from "@/ui/time";
import { isTouch, takeShared, type Shared } from "@/platform";
import { usePresence } from "@/ui/hooks";
import { matches } from "./people";

export function ForwardHost() {
  const events = useUi((s) => s.forwarding);
  const { value, leaving } = usePresence(events, 260);
  return value ? <div key={value[0]?.getId()} className="modal-host" data-leaving={leaving || undefined} inert={leaving}><ForwardDialog events={value} /></div> : null;
}
function ForwardDialog({ events }: { events: MatrixEvent[] }) {
  const [comment, setComment] = useState("");
  const [hideSender, setHideSender] = useState(false);
  return (
    <SendTo title={tr`Forward ${plural(events.length, "message")}`} done={tr`Forwarded`} onClose={() => useUi.setState({ forwarding: null })}
      onSend={async (ids) => {
        await forwardMessages(events, ids, { hideSender, comment: comment.trim() || undefined });
        useUi.setState({ selection: null });
      }}>
      {(picked) => picked && <><TextArea label={tr`Add a comment`} value={comment} onChange={setComment} /><ToggleRow title={tr`Hide sender's name`} checked={hideSender} onChange={setHideSender} /></>}
    </SendTo>
  );
}

/** What another app shared to Kite: first the look at it, then who gets it. */
function ShareDialog({ files, text }: Shared) {
  const [words, setWords] = useState(text);
  const [previews] = useState(() => files.map((f) => ({ name: f.name, url: attachmentFrom(f).as === "photo" ? URL.createObjectURL(f) : null })));
  useEffect(() => () => previews.forEach((p) => p.url && URL.revokeObjectURL(p.url)), [previews]);
  const photos = files.length > 0 && previews.every((p) => p.url);
  return (
    <SendTo title={files.length ? tr`Send ${plural(files.length, photos ? "photo" : "file")}` : tr`Send to`} done={tr`Sent`} onClose={closeModal} ready={files.length > 0 || !!words.trim()}
      onSend={async (ids) => {
        // The chat shows how far each one is, and what didn't get through.
        for (const roomId of ids) {
          void (files.length ? sendAttachments(files.map((f) => attachmentFrom(f)), words.trim(), { roomId }) : sendText(words, { roomId })).catch((e: unknown) => console.warn("Send failed", e));
        }
      }}>
      {() => (
        <>
          {files.length > 0 && <div className="share-strip">{previews.map((p, i) => (p.url ? <img key={i} src={p.url} alt={p.name} /> : <span key={i} className="share-file"><Icon name="file" size={20} /><span>{p.name}</span></span>))}</div>}
          <TextArea label={files.length ? tr`Add a caption` : tr`Message`} value={words} onChange={setWords} />
        </>
      )}
    </SendTo>
  );
}
/** Shows what another app has shared, if there is something and Kite is open for it. Otherwise it waits. */
export async function openShared(): Promise<void> {
  if (useClientStore.getState().phase !== "ready" || useLocked.getState().locked) return;
  try {
    const shared = await takeShared();
    if (shared) openModal(<ShareDialog key={crypto.randomUUID()} {...shared} />);
  } catch (e) {
    console.warn("Could not read what was shared", e);
    toast(tr`Couldn't open what you shared`);
  }
}

/** Picks chats, one or several. `children` gets whether any are picked, and shows what else there is to say. */
function SendTo({ title, done, ready = true, onSend, onClose, children }: { title: string; done: string; ready?: boolean; onSend: (roomIds: string[]) => Promise<void>; onClose: () => void; children: (picked: boolean) => ReactNode }) {
  const client = useClient();
  const { chats, order } = useChats();
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hasSaved = [...chats.values()].some((c) => c.kind === "saved");
  const list = order.map((id) => chats.get(id)!).filter((c) => c.kind !== "space" && c.membership === "join" && matches(q, c.name, c.peerId) && client.getRoom(c.roomId)?.maySendMessage())
    .sort((a, b) => Number(b.kind === "saved") - Number(a.kind === "saved"));
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const ids = await Promise.all(picked.map((id) => (id === "saved" ? openSavedMessages() : id)));
      await onSend(ids);
      onClose();
      if (ids.length === 1 && chats.get(ids[0]!)?.kind !== "saved" && picked[0] !== "saved") useUi.getState().openRoom(ids[0]!);
      else toast(ids.length === 1 ? tr`Saved` : tr`${done} to ${plural(ids.length, "chat")}#chats`);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  const more = children(picked.length > 0);
  return (
    <Sheet onClose={onClose}><SheetPage title={title} action={<Button busy={busy} disabled={!picked.length || !ready} onClick={() => void send()}>{tr`Send`}</Button>} top={<><SearchField value={q} onChange={setQ} autoFocus={!isTouch} placeholder={tr`Search chats`} />{more && <div className="forward-options">{more}</div>}</>}>
      <Section>
        {!hasSaved && matches(q, tr`Saved Messages`) && <Row leading={<><CheckMark checked={picked.includes("saved")} /><Avatar id="saved" name="" kind="saved" size={42} /></>} title={tr`Saved Messages`} onClick={() => toggle("saved")} />}
        {list.map((c) => <Row key={c.roomId} leading={<><CheckMark checked={picked.includes(c.roomId)} /><Avatar id={c.peerId ?? c.roomId} name={c.name} mxc={c.avatarMxc} kind={c.kind === "saved" ? "saved" : undefined} size={42} /></>} title={c.name} onClick={() => toggle(c.roomId)} />)}
      </Section>
      {!list.length && <p className="muted center">{tr`No chats found`}</p>}
      {error && <p className="error-text" role="alert">{error}</p>}
    </SheetPage></Sheet>
  );
}
