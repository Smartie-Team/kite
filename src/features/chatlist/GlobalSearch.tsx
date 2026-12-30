import { tr } from "@/i18n";
import { enter } from "@/features/chat/enter";
import { EventType, type MatrixEvent } from "matrix-js-sdk";
import { useMemo } from "react";
import { useClient } from "@/matrix/client";
import { isMessageLike, memberName, plainBody, summarize, truncate } from "@/matrix/events";
import { parseMatrixLink } from "@/matrix/links";
import { hasWords, wordsOf } from "@/matrix/searchBook";
import { useEncryptedSearch } from "@/matrix/searchIndex";
import { joinByAddress, openOrCreateDm, useChats } from "@/matrix/rooms";
import { useAsync, useDebounced } from "@/ui/hooks";
import { Avatar, Button, Empty, Row, Section, Spinner } from "@/ui/kit";
import { useUi } from "@/ui/store";
import { listTime, longDate, plural } from "@/ui/time";
import { openLink, openMessage } from "../chat/navigate";
import { matches, usePeopleSearch } from "../compose/people";
import { ChatRow } from "./ChatList";

interface Hit {
  roomId: string;
  eventId: string;
  sender: string;
  text: string;
  ts: number;
}

export function GlobalSearch({ query, onDone }: { query: string; onDone: () => void }) {
  const client = useClient();
  const { chats, order } = useChats();
  const q = query.trim();
  const dq = useDebounced(q, 350);
  const { others, loading: peopleLoading } = usePeopleSearch(query);
  const found = q ? order.map((id) => chats.get(id)!).filter((c) => matches(q, c.name, c.peerId, client.getRoom(c.roomId)?.getCanonicalAlias())) : [];

  // The server can search only unencrypted chats. Kite reads the encrypted ones itself, and what's on hand comes first.
  const secret = useEncryptedSearch(dq);
  const local = useMemo<Hit[]>(() => {
    const words = wordsOf(dq);
    if (dq.length < 2) return [];
    const hits: Hit[] = [];
    for (const room of client.getRooms()) {
      if (room.getMyMembership() !== "join") continue;
      for (const ev of [...room.getLiveTimeline().getEvents(), ...room.getThreads().flatMap((t) => t.liveTimeline.getEvents())]) if (isMessageLike(ev) && !ev.isRedacted() && hasWords(plainBody(ev.getContent()), words)) hits.push(toHit(ev));
    }
    return hits.sort((a, b) => b.ts - a.ts).slice(0, 60);
  }, [dq]);
  const { data: remote, loading: remoteLoading } = useAsync(async (): Promise<Hit[]> => {
    if (dq.length < 2) return [];
    const res = await client.search({ body: { search_categories: { room_events: { search_term: dq, order_by: "recent" as never, filter: { types: [EventType.RoomMessage], limit: 40 } } } } }).catch(() => null);
    return (res?.search_categories.room_events?.results ?? []).map((r) => ({ roomId: r.result.room_id, eventId: r.result.event_id, sender: r.result.sender, text: plainBody(r.result.content as never), ts: r.result.origin_server_ts }));
  }, [dq]);
  const { data: rooms } = useAsync(async () => {
    if (dq.length < 3) return [];
    const res = await client.publicRooms({ limit: 8, filter: { generic_search_term: dq } } as never).catch(() => null);
    return (res?.chunk ?? []).filter((r) => !useChats.getState().chats.has(r.room_id));
  }, [dq]);

  const messages = useMemo(() => {
    const byId = new Map([...(remote ?? []), ...secret.hits, ...local].map((h) => [h.eventId, h]));
    return [...byId.values()].filter((h) => chats.has(h.roomId)).sort((a, b) => b.ts - a.ts).slice(0, 300);
  }, [local, remote, secret.hits]);

  if (!q) {
    const recent = order.map((id) => chats.get(id)!).filter((c) => c.kind === "dm" && !c.archived).slice(0, 12);
    return (
      <div className="scroll global-search">
        {recent.length > 0 && <div className="people-strip">{recent.map((c) => <button key={c.roomId} type="button" onClick={() => (onDone(), useUi.getState().openRoom(c.roomId))}><Avatar id={c.peerId!} name={c.name} mxc={c.avatarMxc} size={56} online={c.online} /><span>{c.name.split(" ")[0]}</span></button>)}</div>}
        <Empty icon="search" title={tr`Search`}>{tr`Find chats, people, public groups and messages.`}</Empty>
      </div>
    );
  }
  const link = parseMatrixLink(q);
  const busy = peopleLoading || remoteLoading || dq !== q;
  const nothing = !busy && !secret.busy && !found.length && !others.length && !messages.length && !rooms?.length && !link;
  return (
    <div className="scroll global-search">
      {link && <Section><Row icon="link" accent title={tr`Open ${link.type === "user" ? link.userId : link.id}`} onClick={() => (onDone(), openLink(q))} /></Section>}
      {found.length > 0 && <section><h3>{tr`Chats`}</h3>{found.slice(0, 20).map((c) => <ChatRow key={c.roomId} chat={c} onOpen={onDone} />)}</section>}
      {others.length > 0 && <section><h3>{tr`People`}</h3>{others.slice(0, 10).map((p) => <Row key={p.userId} leading={<Avatar id={p.userId} name={p.name} mxc={p.avatarMxc} size={46} />} title={p.name} subtitle={p.userId} onClick={() => enter(() => openOrCreateDm(p.userId), { done: onDone })} />)}</section>}
      {!!rooms?.length && <section><h3>{tr`Public chats`}</h3>{rooms.map((r) => <Row key={r.room_id} leading={<Avatar id={r.room_id} name={r.name ?? r.room_id} mxc={r.avatar_url} size={46} />} title={r.name ?? r.canonical_alias ?? r.room_id} subtitle={plural(r.num_joined_members, "member")} onClick={() => enter(() => joinByAddress(r.canonical_alias ?? r.room_id), { label: tr`Joining ${r.name ?? tr`the chat`}…`, done: onDone })} />)}</section>}
      {messages.length > 0 && (
        <section><h3>{tr`Messages`}</h3>
          {messages.map((h) => {
            const c = chats.get(h.roomId)!;
            const room = client.getRoom(h.roomId)!;
            return <Row key={h.eventId} leading={<Avatar id={c.peerId ?? c.roomId} name={c.name} mxc={c.avatarMxc} kind={c.kind === "saved" ? "saved" : undefined} size={46} />} title={c.name} subtitle={<>{c.kind === "group" && `${memberName(room, h.sender)}: `}<Marked text={h.text} q={dq} /></>} value={listTime(h.ts)} onClick={() => (onDone(), void openMessage(h.roomId, h.eventId))} />;
          })}
        </section>
      )}
      {(busy || secret.busy) && <div className="center"><Spinner size={22} /></div>}
      {nothing && <Empty icon="search" title={tr`No results`}>{tr`Nothing matches “${truncate(q, 40)}”.`}</Empty>}
      {dq.length >= 2 && dq === q && secret.back !== null && (
        <div className="search-reach">
          <p className="section-footer" role="status">{secret.failed && <>{tr`Couldn't go further back.`} </>}{Number.isFinite(secret.back) ? tr`Encrypted chats are searched back to ${longDate(secret.back)}.` : tr`Encrypted chats haven't been searched yet.`}</p>
          {!secret.busy && <Button variant="plain" onClick={secret.more}>{tr`Search further back`}</Button>}
        </div>
      )}
    </div>
  );
  function toHit(ev: MatrixEvent): Hit {
    const room = client.getRoom(ev.getRoomId())!;
    return { roomId: room.roomId, eventId: ev.getId()!, sender: ev.getSender()!, text: plainBody(ev.getContent()) || summarize(ev, room), ts: ev.getTs() };
  }
}

/** Shows the part of the message around the match. */
export function Marked({ text, q }: { text: string; q: string }) {
  const t = text.toLowerCase();
  // All of it if it's there in one piece, or else each word.
  const parts = t.includes(q.toLowerCase()) ? [q.toLowerCase()] : wordsOf(q);
  const first = Math.min(...parts.map((p) => t.indexOf(p)).filter((i) => i >= 0));
  // Some letters change their length in lower case, and then the places don't fit.
  if (!Number.isFinite(first) || t.length !== text.length) return <>{truncate(text, 100)}</>;
  const start = Math.max(0, first - 24);
  const out: React.ReactNode[] = [];
  let i = start;
  while (i < start + 120) {
    const [at, part] = parts.map((p) => [t.indexOf(p, i), p] as const).filter(([k]) => k >= 0 && k < start + 120).sort((a, b) => a[0] - b[0])[0] ?? [-1, ""];
    if (at < 0) break;
    out.push(text.slice(i, at), <mark key={at}>{text.slice(at, at + part.length)}</mark>);
    i = at + part.length;
  }
  return <>{start > 0 && "…"}{out}{text.slice(i, Math.max(i, start + 120))}</>;
}
