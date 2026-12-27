import type { MatrixEvent } from "matrix-js-sdk";
import { useState } from "react";
import { forwardMessages } from "@/matrix/messages";
import { openSavedMessages, useChats } from "@/matrix/rooms";
import { useClient } from "@/matrix/client";
import { Avatar, Button, CheckMark, Field, Row, SearchField, Section, ToggleRow } from "@/ui/kit";
import { Sheet, SheetPage } from "@/ui/Sheet";
import { errorText, toast, useUi } from "@/ui/store";
import { plural } from "@/ui/time";
import { isTouch } from "@/platform";
import { usePresence } from "@/ui/hooks";
import { matches } from "./people";

export function ForwardHost() {
  const events = useUi((s) => s.forwarding);
  const { value, leaving } = usePresence(events, 260);
  return value ? <div key={value[0]?.getId()} className="modal-host" data-leaving={leaving || undefined} inert={leaving}><ForwardDialog events={value} /></div> : null;
}
function ForwardDialog({ events }: { events: MatrixEvent[] }) {
  const client = useClient();
  const { chats, order } = useChats();
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [comment, setComment] = useState("");
  const [hideSender, setHideSender] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => useUi.setState({ forwarding: null });
  const hasSaved = [...chats.values()].some((c) => c.kind === "saved");
  const list = order.map((id) => chats.get(id)!).filter((c) => c.membership === "join" && matches(q, c.name, c.peerId) && client.getRoom(c.roomId)?.maySendMessage())
    .sort((a, b) => Number(b.kind === "saved") - Number(a.kind === "saved"));
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const ids = await Promise.all(picked.map((id) => (id === "saved" ? openSavedMessages() : id)));
      await forwardMessages(events, ids, { hideSender, comment: comment.trim() || undefined });
      useUi.setState({ selection: null });
      close();
      if (ids.length === 1 && chats.get(ids[0]!)?.kind !== "saved" && picked[0] !== "saved") useUi.getState().openRoom(ids[0]!);
      else toast(ids.length === 1 ? "Saved" : `Forwarded to ${plural(ids.length, "chat")}`);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <Sheet onClose={close}><SheetPage title={`Forward ${plural(events.length, "message")}`} action={<Button busy={busy} disabled={!picked.length} onClick={() => void send()}>Send</Button>} top={<><SearchField value={q} onChange={setQ} autoFocus={!isTouch} placeholder="Search chats" />{picked.length > 0 && <div className="forward-options"><Field label="Add a comment" value={comment} onChange={(e) => setComment(e.target.value)} /><ToggleRow title="Hide sender's name" checked={hideSender} onChange={setHideSender} /></div>}</>}>
      <Section>
        {!hasSaved && matches(q, "Saved Messages") && <Row leading={<><CheckMark checked={picked.includes("saved")} /><Avatar id="saved" name="" kind="saved" size={42} /></>} title="Saved Messages" onClick={() => toggle("saved")} />}
        {list.map((c) => <Row key={c.roomId} leading={<><CheckMark checked={picked.includes(c.roomId)} /><Avatar id={c.peerId ?? c.roomId} name={c.name} mxc={c.avatarMxc} kind={c.kind === "saved" ? "saved" : undefined} size={42} /></>} title={c.name} onClick={() => toggle(c.roomId)} />)}
      </Section>
      {!list.length && <p className="muted center">No chats found</p>}
      {error && <p className="error-text" role="alert">{error}</p>}
    </SheetPage></Sheet>
  );
}
