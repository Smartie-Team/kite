import { tr } from "@/i18n";
import { useRef, useState } from "react";
import { useClient } from "@/matrix/client";
import { userLink } from "@/matrix/links";
import { useChats } from "@/matrix/rooms";
import { shareText } from "@/platform";
import { callSummary, isCallEvent } from "@/matrix/events";
import { startCall } from "@/matrix/calls";
import { useGlobalTick } from "@/matrix/hub";
import { Avatar, Empty, IconButton, Row, SearchField, Section, Spinner } from "@/ui/kit";
import { Pager, TabMark } from "@/ui/Pager";
import { attempt, openModal, toast } from "@/ui/store";
import { lastSeen, listTime } from "@/ui/time";
import { NewChatDialog, startChat } from "../compose/NewChat";
import { usePeopleSearch } from "../compose/people";

export function Contacts() {
  const client = useClient();
  useGlobalTick();
  const [q, setQ] = useState("");
  const { contacts, others, loading } = usePeopleSearch(q);
  const sorted = q ? contacts : [...contacts].sort((a, b) => Number(!!b.online) - Number(!!a.online) || a.name.localeCompare(b.name));
  const status = (id: string) => {
    const u = client.getUser(id);
    return lastSeen(u?.presence, u?.lastActiveAgo ? u.lastActiveAgo + (Date.now() - u.lastPresenceTs) : undefined, u?.currentlyActive);
  };
  return (
    <div className="pane">
      <header className="list-header" data-tauri-drag-region><h1>{tr`Contacts`}</h1><IconButton icon="user-plus" label={tr`Add contact`} onClick={() => openModal(<NewChatDialog />)} /><div className="list-search"><SearchField value={q} onChange={setQ} placeholder={tr`Search people`} /></div></header>
      <div className="scroll">
        {!q && <Section><Row icon="share" accent title={tr`Invite friends`} onClick={() => attempt(async () => (await shareText(`Chat with me on Matrix: ${userLink(client.getSafeUserId())}`)) === "copied" && toast(tr`Invite link copied`))} /></Section>}
        {sorted.length > 0 && <Section>{sorted.map((p) => <Row key={p.userId} leading={<Avatar id={p.userId} name={p.name} mxc={p.avatarMxc} size={46} online={p.online} />} title={p.name} subtitle={status(p.userId)} onClick={() => startChat(p.userId)} />)}</Section>}
        {others.length > 0 && <Section title={tr`More people`}>{others.map((p) => <Row key={p.userId} leading={<Avatar id={p.userId} name={p.name} mxc={p.avatarMxc} size={46} />} title={p.name} subtitle={p.userId} onClick={() => startChat(p.userId)} />)}</Section>}
        {loading && <div className="center"><Spinner size={22} /></div>}
        {!sorted.length && !others.length && !loading && <Empty icon="user" title={q ? tr`Nobody found` : tr`No contacts yet`}>{q ? tr`Try a full address like @name:server.org.` : tr`People you chat with appear here.`}</Empty>}
      </div>
    </div>
  );
}

export function Calls() {
  const client = useClient();
  useGlobalTick();
  const [missedOnly, setMissedOnly] = useState(false);
  const chats = useChats((s) => s.chats);
  const strip = useRef<HTMLDivElement>(null);
  const all = [...chats.values()].filter((c) => c.kind === "dm" && c.membership === "join").flatMap((c) => {
    const room = client.getRoom(c.roomId)!;
    return room.getLiveTimeline().getEvents().filter((e) => isCallEvent(e) && !e.isRedacted()).map((ev) => ({ c, ev, s: callSummary(ev, room) }));
  }).sort((a, b) => b.ev.getTs() - a.ev.getTs());
  const page = (id: "all" | "missed") => {
    const calls = (id === "missed" ? all.filter((x) => x.s.missed) : all).slice(0, 100);
    return (
      <div className="scroll">
        {calls.length > 0 && <Section footer={tr`Shows calls from the part of each chat that's loaded on this device.`}>{calls.map(({ c, ev, s }) => (
          <Row key={ev.getId()} leading={<Avatar id={c.peerId ?? c.roomId} name={c.name} mxc={c.avatarMxc} size={46} />} title={<span data-missed={s.missed || undefined}>{c.name}</span>} subtitle={s.text}
            value={<span className="call-row-end">{listTime(ev.getTs())}<IconButton icon={s.video ? "video" : "phone"} label={tr`Call ${c.name}`} onClick={(e) => (e.stopPropagation(), attempt(() => startCall(c.roomId, s.video)))} /></span>} />
        ))}</Section>}
        {!calls.length && <Empty icon="phone" title={id === "missed" ? tr`No missed calls` : tr`No recent calls`}>{id === "all" && tr`Call someone from the top of their chat.`}</Empty>}
      </div>
    );
  };
  return (
    <div className="pane">
      <header className="list-header" data-tauri-drag-region><h1>{tr`Calls`}</h1>
        <div ref={strip} className="segmented" role="tablist"><TabMark /><button type="button" role="tab" aria-selected={!missedOnly} onClick={() => setMissedOnly(false)}>{tr`All`}</button><button type="button" role="tab" aria-selected={missedOnly} onClick={() => setMissedOnly(true)}>{tr`Missed`}</button></div>
      </header>
      <Pager ids={["all", "missed"] as const} current={missedOnly ? "missed" : "all"} onChange={(id) => setMissedOnly(id === "missed")} page={page} strip={strip} />
    </div>
  );
}
