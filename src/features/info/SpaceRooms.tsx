import { tr, translate } from "@/i18n";
import { enter } from "@/features/chat/enter";
import { EventType, type Room } from "matrix-js-sdk";
import { useState } from "react";
import { useClient } from "@/matrix/client";
import { addToSpace, joinByAddress, removeFromSpace, spaceChildren, useChats } from "@/matrix/rooms";
import { isTouch } from "@/platform";
import { useAsync } from "@/ui/hooks";
import { Avatar, Button, CheckMark, Row, SearchField, Section, Spinner } from "@/ui/kit";
import { Sheet, SheetPage } from "@/ui/Sheet";
import { anchorOf, attempt, closeModal, openMenu, openModal, useUi } from "@/ui/store";
import { plural } from "@/ui/time";
import { ABOUT, CreateChatDialog } from "../compose/NewChat";
import { matches } from "../compose/people";

export function SpaceRooms({ room }: { room: Room }) {
  const client = useClient();
  const chats = useChats((s) => s.chats);
  const { data, loading, error } = useAsync(async () => (await client.getRoomHierarchy(room.roomId, 100, 1)).rooms.filter((r) => r.room_id !== room.roomId), [room, spaceChildren(room).join()]);
  const canManage = room.currentState.maySendStateEvent(EventType.SpaceChild, client.getSafeUserId());
  const create = (at: { x: number; y: number }) => openMenu((["group", "channel", "space"] as const).map((kind) => ({ label: translate(`New ${kind}`), icon: ABOUT[kind].icon, onSelect: () => openModal(<CreateChatDialog kind={kind} parentSpaceId={room.roomId} />) })), at);
  const open = (id: string, space: boolean) => (space ? useUi.getState().pushInfo({ type: "chat", roomId: id }) : useUi.getState().openRoom(id));
  return (
    <Section title={tr`Chats in this space`}>
      {canManage && <div onClick={(e) => create(anchorOf(e))}><Row icon="plus" accent title={tr`Create a chat here`} onClick={() => undefined} /></div>}
      {canManage && <Row icon="folder" accent title={tr`Add existing chats`} onClick={() => openModal(<AddExisting space={room} />)} />}
      {loading && !data && <div className="center"><Spinner size={22} /></div>}
      {error && <p className="error-text">{error.message}</p>}
      {data?.map((r) => {
        const joined = chats.get(r.room_id)?.membership === "join";
        const space = r.room_type === "m.space";
        const name = r.name ?? r.canonical_alias ?? tr`Unnamed chat`;
        const via = room.currentState.getStateEvents(EventType.SpaceChild, r.room_id)?.getContent().via as string[] | undefined;
        return (
          <Row key={r.room_id} leading={<Avatar id={r.room_id} name={name} mxc={r.avatar_url} size={42} />} title={name} subtitle={`${space ? tr`Space · ` : ""}${plural(r.num_joined_members, "member")}`}
            value={joined ? undefined : <Button variant="tinted" onClick={(e) => (e.stopPropagation(), enter(() => joinByAddress(r.room_id, via), { label: tr`Joining ${name}…`, open: (id) => open(id, space) }))}>{tr`Join`}</Button>}
            onClick={joined ? () => open(r.room_id, space) : undefined}
            onMenu={canManage ? (at) => openMenu([{ label: tr`Remove from space`, icon: "close", danger: true, onSelect: () => attempt(() => removeFromSpace(room.roomId, r.room_id)) }], at) : undefined} />
        );
      })}
    </Section>
  );
}

function AddExisting({ space }: { space: Room }) {
  const { chats, order } = useChats();
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const inside = spaceChildren(space);
  const list = order.map((id) => chats.get(id)!).filter((c) => (c.kind === "group" || c.kind === "channel" || c.kind === "space") && c.roomId !== space.roomId && c.membership === "join" && !inside.includes(c.roomId) && matches(q, c.name));
  return (
    <Sheet><SheetPage title={tr`Add to ${space.name}`} action={<Button busy={busy} disabled={!picked.length} onClick={() => attempt(async () => {
      setBusy(true);
      try {
        await Promise.all(picked.map((id) => addToSpace(space.roomId, id)));
        closeModal();
      } finally {
        setBusy(false);
      }
    })}>{tr`Add`}</Button>} top={<SearchField value={q} onChange={setQ} autoFocus={!isTouch} />}>
      <p className="sheet-note">{tr`People in the space see a chat here only if they may join it. Private chats stay private until you change “Who can join”.`}</p>
      <Section>{list.map((c) => <Row key={c.roomId} leading={<><CheckMark checked={picked.includes(c.roomId)} /><Avatar id={c.roomId} name={c.name} mxc={c.avatarMxc} size={42} /></>} title={c.name} onClick={() => setPicked((p) => (p.includes(c.roomId) ? p.filter((x) => x !== c.roomId) : [...p, c.roomId]))} />)}</Section>
      {!list.length && <p className="muted center">{tr`No groups or channels to add`}</p>}
    </SheetPage></Sheet>
  );
}
