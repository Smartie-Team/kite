import { tr } from "@/i18n";
import { useMemo, useRef, useState } from "react";
import { useClient } from "@/matrix/client";
import { arrange, inFolder, listFolders, newFolder, saveFolders, saveTabOrder, spaceMembers, spaceTab, tabOrder, type Folder } from "@/matrix/folders";
import { useGlobalTick } from "@/matrix/hub";
import { useChats, type Chat } from "@/matrix/rooms";
import { Avatar, Button, CheckMark, Empty, Field, IconButton, Row, SearchField, Section, ToggleRow } from "@/ui/kit";
import { Sheet, SheetPage } from "@/ui/Sheet";
import { isTouch } from "@/platform";
import { useReorder } from "@/ui/reorder";
import { attempt, closeModal, errorText, openModal, useUi } from "@/ui/store";
import { plural } from "@/ui/time";
import { matches } from "../compose/people";

export function Folders() {
  const client = useClient();
  useGlobalTick();
  const chats = useChats((s) => s.chats);
  const folders = listFolders(client);
  // The new order shows at once, not when the server has confirmed it.
  const [wanted, setWanted] = useState<string[] | null>(null);
  const tabs = arrange([
    ...folders.map((folder) => ({ id: folder.id, folder, space: undefined })),
    ...[...chats.values()].filter((c) => c.kind === "space" && c.membership === "join").sort((a, b) => a.name.localeCompare(b.name)).map((space) => ({ id: spaceTab(space.roomId), folder: undefined, space })),
  ], wanted ?? tabOrder(client));
  const latest = useRef(wanted);
  const grip = useReorder(tabs.map((t) => t.id), (order) => {
    setWanted((latest.current = order));
    attempt(async () => {
      try {
        await saveTabOrder(order);
      } finally {
        if (latest.current === order) setWanted(null);
      }
    });
  });
  const count = (test: (c: Chat) => boolean) => plural([...chats.values()].filter((c) => c.kind !== "space" && test(c)).length, "chat");
  return (
    <>
      <Section title={tr`Your folders`} footer={tr`Folders and spaces show as tabs above your chats, the same on all your devices.${tabs.length > 1 ? tr` Drag one by its handle to move it.` : ""}`}>
        {tabs.map(({ id, folder: f, space }) => {
          const name = f ? (f.emoji ? `${f.emoji} ${f.title}` : f.title) : space!.name;
          const members = space && spaceMembers(client, space.roomId);
          return (
            <div key={id} className="sort-row" data-sort={id}>
              {f ? <Row icon="folder" title={name} subtitle={count((c) => inFolder(f, c))} onClick={() => openModal(<FolderDialog folder={f} />)} />
                : <Row icon="users" title={name} subtitle={tr`Space · ${count((c) => members!.has(c.roomId))}`} onClick={() => useUi.getState().pushInfo({ type: "chat", roomId: space!.roomId })} />}
              {tabs.length > 1 && <IconButton icon="grip" label={tr`Move ${name}`} {...grip(id)} />}
            </div>
          );
        })}
        <Row icon="plus" accent title={tr`Create a folder`} onClick={() => openModal(<FolderDialog folder={newFolder()} />)} />
      </Section>
      {!folders.length && (
        <Section title={tr`Suggestions`}>
          <Row icon="chat" title={tr`Unread`} subtitle={tr`Chats with new messages`} value={<Button variant="tinted" onClick={() => attempt(() => saveFolders([...folders, { ...newFolder(), title: tr`Unread`, types: ["contacts", "groups", "channels"], excludeRead: true }]))}>{tr`Add`}</Button>} />
          <Row icon="user" title={tr`Personal`} subtitle={tr`Only one-to-one chats`} value={<Button variant="tinted" onClick={() => attempt(() => saveFolders([...folders, { ...newFolder(), title: tr`Personal`, types: ["contacts"] }]))}>{tr`Add`}</Button>} />
        </Section>
      )}
    </>
  );
}

const TYPES: [Folder["types"][number], string][] = [["contacts", tr`Contacts`], ["groups", tr`Groups`], ["channels", tr`Channels`]];
export function FolderDialog({ folder }: { folder: Folder }) {
  const client = useClient();
  const chats = useChats((s) => s.chats);
  const [f, setF] = useState(folder);
  const [picking, setPicking] = useState<"include" | "exclude" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const exists = listFolders(client).some((x) => x.id === folder.id);
  const empty = !f.types.length && !f.include.length;
  const save = async () => {
    setBusy(true);
    try {
      const all = listFolders(client);
      const clean = { ...f, title: f.title.trim() };
      await saveFolders(exists ? all.map((x) => (x.id === f.id ? clean : x)) : [...all, clean]);
      closeModal();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  const [dir, setDir] = useState<"push" | "pop">();
  if (picking) return <Sheet dir={dir}><PickChats title={picking === "include" ? tr`Always show` : tr`Never show`} initial={f[picking]} onBack={() => (setDir("pop"), setPicking(null))} onDone={(ids) => (setF({ ...f, [picking]: ids, [picking === "include" ? "exclude" : "include"]: f[picking === "include" ? "exclude" : "include"].filter((x) => !ids.includes(x)) }), setDir("pop"), setPicking(null))} /></Sheet>;
  const names = (ids: string[]) => ids.map((id) => chats.get(id)?.name).filter(Boolean).join(", ") || tr`None`;
  return (
    <Sheet dir={dir}><SheetPage title={exists ? tr`Edit folder` : tr`New folder`} action={<Button busy={busy} disabled={!f.title.trim() || empty} onClick={() => void save()}>{tr`Save`}</Button>}>
      <Field label={tr`Folder name`} value={f.title} maxLength={24} autoFocus={!exists || !isTouch} onChange={(e) => setF({ ...f, title: e.target.value })} error={error} />
      <Section title={tr`Include`}>
        {TYPES.map(([id, label]) => <ToggleRow key={id} title={label} checked={f.types.includes(id)} onChange={(v) => setF({ ...f, types: v ? [...f.types, id] : f.types.filter((t) => t !== id) })} />)}
        <Row title={tr`Specific chats`} subtitle={names(f.include)} chevron onClick={() => (setDir("push"), setPicking("include"))} />
      </Section>
      <Section title={tr`Leave out`}>
        <ToggleRow title={tr`Muted`} checked={f.excludeMuted} onChange={(v) => setF({ ...f, excludeMuted: v })} />
        <ToggleRow title={tr`Read`} checked={f.excludeRead} onChange={(v) => setF({ ...f, excludeRead: v })} />
        <Row title={tr`Specific chats`} subtitle={names(f.exclude)} chevron onClick={() => (setDir("push"), setPicking("exclude"))} />
      </Section>
      {exists && <Section footer={tr`The chats in it stay where they are.`}><Row icon="trash" danger title={tr`Delete folder`} onClick={() => attempt(async () => (await saveFolders(listFolders(client).filter((x) => x.id !== f.id)), closeModal()))} /></Section>}
    </SheetPage></Sheet>
  );
}
function PickChats({ title, initial, onBack, onDone }: { title: string; initial: string[]; onBack: () => void; onDone: (ids: string[]) => void }) {
  const { chats, order } = useChats();
  const [q, setQ] = useState("");
  const [ids, setIds] = useState(initial);
  const list = useMemo(() => order.map((id) => chats.get(id)!).filter((c: Chat) => c.membership === "join" && matches(q, c.name)), [chats, order, q]);
  return (
    <SheetPage title={title} onBack={onBack} action={<Button onClick={() => onDone(ids)}>{tr`Done`}</Button>} top={<SearchField value={q} onChange={setQ} autoFocus={!isTouch} placeholder={tr`Search chats`} />}>
      <div className="dialog-list">{list.map((c) => <Row key={c.roomId} leading={<><CheckMark checked={ids.includes(c.roomId)} /><Avatar id={c.peerId ?? c.roomId} name={c.name} mxc={c.avatarMxc} kind={c.kind === "saved" ? "saved" : undefined} size={40} /></>} title={c.name} onClick={() => setIds((p) => (p.includes(c.roomId) ? p.filter((x) => x !== c.roomId) : [...p, c.roomId]))} />)}{!list.length && <Empty icon="search" title={tr`No chats found`} />}</div>
    </SheetPage>
  );
}
