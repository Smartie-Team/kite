import { tr, translate } from "@/i18n";
import { enter } from "@/features/chat/enter";
import { useEffect, useRef, useState } from "react";
import { useClient } from "@/matrix/client";
import { useGlobalTick } from "@/matrix/hub";
import { parseMatrixLink } from "@/matrix/links";
import { createChat, joinByAddress, openOrCreateDm, openSavedMessages, RoomLate, spacesToFill, useChats, type CreateChatOptions } from "@/matrix/rooms";
import { isTouch, pickFiles, picksFiles } from "@/platform";
import { QrScanner } from "../crypto/Verification";
import { openChat, openLink } from "../chat/navigate";
import { useDebounced } from "@/ui/hooks";
import { Icon, type IconName } from "@/ui/Icon";
import { Avatar, Button, CheckMark, Field, IconButton, PickRow, Row, SearchField, Section, Spinner, TextArea, ToggleRow } from "@/ui/kit";
import { Sheet, SheetPage, useSteps } from "@/ui/Sheet";
import { attempt, closeModal, errorText, openMenu, useUi, toast } from "@/ui/store";
import { lastSeen, plural } from "@/ui/time";
import { matches, usePeopleSearch, type Person } from "./people";

export const startChat = (userId: string) => enter(() => openOrCreateDm(userId));

function PersonRow({ p, onClick, selected, subtitle = p.userId }: { p: Person; onClick: () => void; selected?: boolean; subtitle?: string }) {
  return (
    <Row leading={<>{selected !== undefined && <CheckMark checked={selected} />}<Avatar id={p.userId} name={p.name} mxc={p.avatarMxc} size={42} online={p.online} /></>} title={p.name} subtitle={subtitle} onClick={onClick} />
  );
}

/* ---------- start a conversation ---------- */

type Kind = CreateChatOptions["kind"];
type Step = "start" | Kind | "directory" | "scan" | "explain";

export function NewChatDialog() {
  const nav = useSteps<Step>("start");
  // Kept here, so it's still there after looking at something and coming back.
  const [q, setQ] = useState("");
  const [inner, setInner] = useState<"push" | "pop">();
  const { step, back } = nav;
  const leave = () => (setInner(undefined), back());
  return (
    <Sheet dir={inner ?? nav.dir}>
      {step === "start" ? <StartPage q={q} setQ={setQ} go={(s) => (setInner(undefined), nav.go(s))} />
        : step === "directory" ? <DirectoryPage onBack={leave} />
        : step === "scan" ? <ScanPage onBack={leave} />
        : step === "explain" ? <ExplainPage onBack={leave} />
        : <CreateSteps kind={step} onBack={leave} onMove={setInner} />}
    </Sheet>
  );
}

function StartPage({ q, setQ, go }: { q: string; setQ: (q: string) => void; go: (s: Step) => void }) {
  const client = useClient();
  useGlobalTick();
  const { contacts, others, loading } = usePeopleSearch(q);
  const link = parseMatrixLink(q);
  const openLinked = () => (closeModal(), openLink(q.trim()));
  const saved = () => enter(openSavedMessages);
  const first = contacts[0] ?? others[0];
  const status = (id: string) => {
    const u = client.getUser(id);
    return lastSeen(u?.presence, u?.lastActiveAgo ? u.lastActiveAgo + (Date.now() - u.lastPresenceTs) : undefined, u?.currentlyActive);
  };
  return (
    <SheetPage title={tr`New message`} action={<IconButton icon="qr" label={tr`Scan a QR code`} onClick={() => go("scan")} />}
      top={<SearchField value={q} onChange={setQ} autoFocus={!isTouch} placeholder={tr`Name, @user:server or link`} onKeyDown={(e) => {
        if (e.key !== "Enter" || !q.trim()) return;
        if (link?.type === "room") openLinked();
        else if (first && !loading) void startChat(first.userId);
      }} />}>
      {!q && (
        <Section>
          <Row icon="users" accent title={tr`New group`} subtitle={tr`Everyone can write`} onClick={() => go("group")} />
          <Row icon="channel" accent title={tr`New channel`} subtitle={tr`You post, others read`} onClick={() => go("channel")} />
          <Row icon="folder" accent title={tr`New space`} subtitle={tr`Groups and channels kept together`} onClick={() => go("space")} />
          <Row icon="globe" accent title={tr`Explore public chats`} subtitle={tr`Find something to join`} onClick={() => go("directory")} />
        </Section>
      )}
      {!q && <button type="button" className="link sheet-link" onClick={() => go("explain")}>{tr`What are groups, channels and spaces?`}</button>}
      {link?.type === "room" && <Section><Row icon="link" accent title={tr`Open ${link.id}`} onClick={openLinked} /></Section>}
      {q.trim() && matches(q, tr`Saved Messages`) && <Section><Row leading={<Avatar id="saved" name="" kind="saved" size={42} />} title={tr`Saved Messages`} onClick={saved} /></Section>}
      {contacts.length > 0 && <Section title={tr`Contacts`}>{contacts.map((p) => <PersonRow key={p.userId} p={p} subtitle={status(p.userId)} onClick={() => startChat(p.userId)} />)}</Section>}
      {others.length > 0 && <Section title={tr`More people`}>{others.map((p) => <PersonRow key={p.userId} p={p} onClick={() => startChat(p.userId)} />)}</Section>}
      {loading && <div className="center"><Spinner size={22} /></div>}
      {q.trim().length >= 2 && !loading && !contacts.length && !others.length && link?.type !== "room" && <p className="muted center">{tr`Nobody found. Try a full address like @name:server.org.`}</p>}
    </SheetPage>
  );
}

function ScanPage({ onBack }: { onBack: () => void }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <SheetPage title={tr`Scan a QR code`} onBack={onBack}>
      {error ? <p className="error-text center">{error}</p> : <QrScanner onError={setError} onCode={(_, text) => {
        const link = parseMatrixLink(text);
        if (!link) return setError(tr`That code isn't a Matrix link`);
        closeModal();
        openLink(text);
      }} />}
      <p className="sheet-note center">{tr`Point the camera at someone's code, or at the code of a group or channel.`}</p>
    </SheetPage>
  );
}

/* ---------- what the kinds of chats are ---------- */

export const ABOUT: Record<Kind, { icon: IconName; title: string; text: string }> = {
  group: { icon: "users", title: tr`Group`, text: tr`Everyone in it can write. Good for family, friends or a team.` },
  channel: { icon: "channel", title: tr`Channel`, text: tr`Only admins post. Everyone else reads and reacts. Good for news and announcements.` },
  space: { icon: "folder", title: tr`Space`, text: tr`Keeps groups, channels and other spaces together, like a shared folder. It has no messages of its own and shows as a tab above your chats.` },
};
function ExplainPage({ onBack }: { onBack: () => void }) {
  return (
    <SheetPage title={tr`How chats work`} onBack={onBack}>
      <div className="explain">
        <Section>{(["group", "channel", "space"] as const).map((k) => <Row key={k} icon={ABOUT[k].icon} title={ABOUT[k].title} subtitle={ABOUT[k].text} />)}</Section>
        <Section title={tr`Private or public`}>
          <Row icon="lock" title={tr`Private`} subtitle={tr`People get in only when someone invites them.`} />
          <Row icon="globe" title={tr`Public`} subtitle={tr`Anyone can find it and join. Kite doesn't encrypt new public chats, because anyone could join and read them anyway.`} />
          <Row icon="shield" title={tr`Encryption is separate`} subtitle={tr`Private means who gets in. Encrypted means that even the server can't read the messages. A private chat can be encrypted or not.`} />
        </Section>
        <Section title={tr`Chats inside a space`}>
          <Row icon="check" title={tr`A space holds groups and channels`} subtitle={tr`It can hold other spaces too. A chat can be in several spaces, or in none. Pick one when you create the chat, or add it later from the space.`} />
          <Row icon="user-plus" title={tr`Joining a space doesn't join its chats`} subtitle={tr`People see the chats that are open to them, and choose which to join.`} />
          <Row icon="key" title={tr`Every chat has its own rule`} subtitle={tr`A public space can have private chats in it. To open a chat to everyone in the space, edit the chat and pick the space under “Who can join”.`} />
        </Section>
        <Section title={tr`Threads`}>
          <Row icon="threads" title={tr`A side talk about one message`} subtitle={tr`Replies in a thread stay out of the main chat. To start one, hold a message and pick “Reply in thread”.`} />
          <Row icon="users" title={tr`Not a separate chat`} subtitle={tr`Everyone in the chat can open its threads, and they're encrypted if the chat is.`} />
          <Row icon="chats" title={tr`All in one place`} subtitle={tr`The Inbox tab lists them from all your chats. What you haven't read comes first.`} />
        </Section>
      </div>
    </SheetPage>
  );
}

/* ---------- pick several people ---------- */

export function PeoplePicker({ picked, onChange, exclude = [] }: { picked: Person[]; onChange: (p: Person[]) => void; exclude?: string[] }) {
  const [q, setQ] = useState("");
  const { contacts, others, loading } = usePeopleSearch(q);
  const has = (p: Person) => picked.some((x) => x.userId === p.userId);
  const toggle = (p: Person) => (onChange(has(p) ? picked.filter((x) => x.userId !== p.userId) : [...picked, p]), setQ(""));
  const list = [...contacts, ...others].filter((p) => !exclude.includes(p.userId));
  return (
    <div className="people-picker">
      <div className="picker-top">
        {picked.length > 0 && <div className="chips">{picked.map((p) => <button key={p.userId} type="button" className="chip" onClick={() => toggle(p)} aria-label={tr`Remove ${p.name}`}><Avatar id={p.userId} name={p.name} mxc={p.avatarMxc} size={24} />{p.name}<Icon name="close" size={13} /></button>)}</div>}
        <SearchField value={q} onChange={setQ} autoFocus={!isTouch} placeholder={tr`Name or @user:server`} />
      </div>
      {list.length > 0 && <Section>{list.map((p) => <PersonRow key={p.userId} p={p} selected={has(p)} onClick={() => toggle(p)} />)}</Section>}
      {loading && <div className="center"><Spinner size={22} /></div>}
      {!list.length && !loading && <p className="muted center">{q ? tr`Nobody found` : tr`Search for people by name or address`}</p>}
    </div>
  );
}

/* ---------- create a group, channel or space ---------- */

export function PhotoPicker({ id, name, mxc, onPick, size = 88 }: { id: string; name: string; mxc?: string | null; onPick: (mxc: string) => Promise<unknown> | void; size?: number }) {
  const client = useClient();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const pick = (file: File) => attempt(async () => {
    setBusy(true);
    try {
      const { content_uri } = await client.uploadContent(await squareImage(file), { type: "image/jpeg", includeFilename: false });
      await onPick(content_uri);
    } finally {
      setBusy(false);
    }
  });
  return (
    <>
      <button type="button" className="photo-picker" aria-label={tr`Choose a photo`} onClick={() => (picksFiles ? attempt(async () => { const [file] = await pickFiles("photos"); if (file) pick(file); }) : input.current?.click())}>
        <Avatar id={id} name={name || "?"} mxc={mxc} size={size} />
        <span>{busy ? <Spinner size={22} /> : <Icon name="camera" size={22} />}</span>
      </button>
      <input ref={input} type="file" accept="image/*" hidden onChange={(e) => (e.target.files?.[0] && pick(e.target.files[0]), (e.target.value = ""))} />
    </>
  );
}
async function squareImage(file: File): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const side = Math.min(bmp.width, bmp.height);
  const out = Math.min(640, side);
  const canvas = Object.assign(document.createElement("canvas"), { width: out, height: out });
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, out, out);
  ctx.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, out, out);
  bmp.close();
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error(tr`Couldn't read that image`))), "image/jpeg", 0.9));
}

const NOUN = { group: "group", channel: "channel", space: "space" } as const;
type CreateStep = "about" | "details" | "people";

/** Creating a chat on its own, for example from inside a space. */
export function CreateChatDialog({ kind, parentSpaceId }: { kind: Kind; parentSpaceId?: string }) {
  const [dir, setDir] = useState<"push" | "pop">();
  return <Sheet dir={dir}><CreateSteps kind={kind} parentSpaceId={parentSpaceId} onMove={setDir} /></Sheet>;
}

/** A group starts with its people. A channel or space starts with what it is, the first time, and then its name. */
function CreateSteps({ kind, parentSpaceId: openedIn, onBack, onMove }: { kind: Kind; parentSpaceId?: string; onBack?: () => void; onMove: (dir: "push" | "pop") => void }) {
  const client = useClient();
  const [order] = useState<CreateStep[]>(() => (kind === "group" ? ["people", "details"] : [...useChats.getState().chats.values()].some((c) => c.kind === kind) ? ["details", "people"] : ["about", "details", "people"]));
  const [at, setAt] = useState(0);
  const [name, setName] = useState("");
  const [topic, setTopic] = useState("");
  const [avatarMxc, setAvatar] = useState<string>();
  const [spaces] = useState(spacesToFill);
  // Someone looking at a space most likely wants the new chat in it.
  const [parentSpaceId, setParent] = useState(() => openedIn ?? spaces.find((s) => `space:${s.roomId}` === useUi.getState().folderId)?.roomId);
  const [access, setAccess] = useState<CreateChatOptions["access"]>(parentSpaceId ? "space" : "invite");
  const pickSpace = (id: string | undefined) => {
    setParent(id);
    setAccess((a) => (a === "public" ? a : id ? "space" : "invite"));
  };
  const [alias, setAlias] = useState("");
  const [encrypted, setEncrypted] = useState(kind === "group");
  const [people, setPeople] = useState<Person[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isPublic = access === "public";
  const free = useAliasCheck(isPublic ? alias : "");
  const space = parentSpaceId ? client.getRoom(parentSpaceId)?.name ?? tr`the space` : null;
  const step = order[at]!;
  const last = at === order.length - 1;
  const back = at > 0 ? () => (onMove("pop"), setAt(at - 1)) : onBack;
  const next = () => (onMove("push"), setAt(at + 1));
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const roomId = await createChat({ kind, name: name.trim(), topic: topic.trim(), avatarMxc, access, alias: alias || undefined, encrypted, parentSpaceId, invite: people.map((p) => p.userId) });
      closeModal();
      openChat(roomId, { space: kind === "space" });
    } catch (e) {
      // It exists, so leaving the form open would invite making it twice.
      if (e instanceof RoomLate) return closeModal(), toast(e.message);
      setError(errorText(e));
      setBusy(false);
    }
  };
  const ready = step === "people" || (!!name.trim() && free !== false);
  const forward = () => ready && !busy && (last ? void create() : next());
  const action = <Button variant={last ? "primary" : "tinted"} busy={busy} disabled={!ready} onClick={forward}>{last ? tr`Create` : step === "people" && !people.length ? tr`Skip` : tr`Next`}</Button>;
  const failed = error && <p className="error-text center" role="alert">{error}</p>;

  if (step === "about") {
    return (
      <SheetPage key="about" title={translate(`New ${NOUN[kind]}`)} onBack={back}>
        <div className="about"><span className="about-icon"><Icon name={ABOUT[kind].icon} size={42} /></span><h3>{kind === "space" ? tr`What is a space?` : tr`What is a channel?`}</h3><p>{ABOUT[kind].text}</p></div>
        <Section>
          {kind === "channel" ? <>
            <Row icon="edit" title={tr`Share the posting`} subtitle={tr`Make someone an admin to let them post too.`} />
            <Row icon="lock" title={tr`Private or public`} subtitle={tr`Invite people yourself, or let anyone find it and subscribe.`} />
            <Row icon="folder" title={tr`Can be in a space`} subtitle={tr`On its own, or next to groups that belong with it.`} />
          </> : <>
            <Row icon="plus" title={tr`Add groups and channels`} subtitle={tr`New ones, or ones you already have.`} />
            <Row icon="user-plus" title={tr`People choose what to join`} subtitle={tr`Joining the space doesn't put them in every chat.`} />
            <Row icon="lock" title={tr`Private chats stay private`} subtitle={tr`Each chat keeps its own rule for who can join.`} />
          </>}
        </Section>
        <Button className="wide-btn" onClick={next}>{translate(`Create a ${NOUN[kind]}`)}</Button>
      </SheetPage>
    );
  }
  if (step === "people") {
    return (
      <SheetPage key="people" title={kind === "channel" ? tr`Add subscribers` : tr`Add people`} onBack={back} action={action}>
        <PeoplePicker picked={people} onChange={setPeople} />
        {failed}
      </SheetPage>
    );
  }
  const choice = (id: CreateChatOptions["access"], title: string, subtitle: string) => <Row leading={<span className="choice-dot" data-on={access === id || undefined} />} title={title} subtitle={subtitle} pressed={access === id} onClick={() => setAccess(id)} />;
  return (
    <SheetPage key="details" title={translate(`New ${NOUN[kind]}`)} onBack={back} action={action}>
      <form onSubmit={(e) => (e.preventDefault(), forward())}>
        <div className="create-head">
          <PhotoPicker id={name || kind} name={name} mxc={avatarMxc} onPick={setAvatar} size={72} />
          <Field label={translate(`${NOUN[kind][0]!.toUpperCase()}${NOUN[kind].slice(1)} name`)} value={name} onChange={(e) => setName(e.target.value)} autoFocus maxLength={128} enterKeyHint={last ? "done" : "next"} />
        </div>
        <TextArea label={tr`Description (optional)`} value={topic} onChange={setTopic} maxLength={1000} />
        {spaces.length > 0 && <Section footer={space ? tr`It shows up in ${space} for everyone who can join it.` : undefined}>
          <PickRow icon="folder" title={kind === "space" ? tr`Inside another space` : tr`Space`} value={space ?? tr`None`} onPick={(at) => openMenu([
            { label: tr`None`, checked: !parentSpaceId, onSelect: () => pickSpace(undefined) },
            ...spaces.map((s, i) => ({ label: s.name, checked: s.roomId === parentSpaceId, separator: i === 0, onSelect: () => pickSpace(s.roomId) })),
          ], at)} />
        </Section>}
        <Section title={tr`Who can join`} footer={isPublic && kind !== "space" ? tr`Public chats aren't end-to-end encrypted, because anyone could join and read them.` : kind === "space" ? tr`This is about the space itself. Every chat in it has its own rule.` : undefined}>
          {space && choice("space", tr`Space members`, tr`Anyone in ${space} can find it and join`)}
          {choice("invite", tr`Private`, tr`Only people who are invited`)}
          {choice("public", tr`Public`, tr`Anyone can find it and join`)}
        </Section>
        {isPublic && <Field label={tr`Public link name`} value={alias} autoCapitalize="none" onChange={(e) => setAlias(e.target.value.toLowerCase().replace(/[^a-z0-9_.-]/g, ""))} error={free === false ? tr`That name is taken` : null} hint={alias ? `#${alias}:${client.getDomain()}` : tr`Optional. Lets people join by address.`} />}
        {!isPublic && kind !== "space" && <Section footer={kind === "channel" ? tr`With encryption, new subscribers may not be able to read older posts.` : undefined}><ToggleRow title={tr`End-to-end encryption`} subtitle={tr`Can't be turned off later`} checked={encrypted} onChange={setEncrypted} /></Section>}
        {failed}
        <button type="submit" hidden />
      </form>
    </SheetPage>
  );
}
export function useAliasCheck(alias: string): boolean | null {
  const client = useClient();
  const d = useDebounced(alias, 400);
  const [free, setFree] = useState<boolean | null>(null);
  useEffect(() => {
    setFree(null);
    if (!d) return;
    let live = true;
    client.getRoomIdForAlias(`#${d}:${client.getDomain()}`).then(() => live && setFree(false), () => live && setFree(true));
    return () => {
      live = false;
    };
  }, [d]);
  return free;
}

/* ---------- public directory ---------- */

function DirectoryPage({ onBack }: { onBack: () => void }) {
  const client = useClient();
  const joined = useChats((s) => s.chats);
  const [q, setQ] = useState("");
  const [server, setServer] = useState("");
  const [rooms, setRooms] = useState<Awaited<ReturnType<typeof client.publicRooms>>["chunk"]>([]);
  const [next, setNext] = useState<string | undefined>();
  const [state, setState] = useState<"loading" | "idle" | "error">("loading");
  const dq = useDebounced(q.trim(), 350);
  const ds = useDebounced(server.trim(), 600);
  // Answers can overtake each other, and only the last question counts.
  const asked = useRef(0);
  const load = async (since?: string) => {
    const mine = ++asked.current;
    setState("loading");
    try {
      const res = await client.publicRooms({ limit: 40, server: ds || undefined, since, filter: dq ? { generic_search_term: dq } : undefined } as never);
      if (mine !== asked.current) return;
      setRooms((prev) => (since ? [...prev, ...res.chunk] : res.chunk));
      setNext(res.next_batch);
      setState("idle");
    } catch {
      if (mine !== asked.current) return;
      setState("error");
      if (!since) setRooms([]);
    }
  };
  useEffect(() => void load(), [dq, ds]);
  return (
    <SheetPage title={tr`Explore public chats`} onBack={onBack} top={<SearchField value={q} onChange={setQ} autoFocus={!isTouch} placeholder={tr`Search public chats`} />}>
      <Field label={tr`Server`} value={server} onChange={(e) => setServer(e.target.value)} autoCapitalize="none" hint={tr`Leave empty for ${client.getDomain()}`} />
      <Section>
        {rooms.map((r) => {
          const chat = joined.get(r.room_id);
          const name = r.name || r.canonical_alias || r.room_id;
          return <Row key={r.room_id} leading={<Avatar id={r.room_id} name={name} mxc={r.avatar_url} size={48} />} title={name} subtitle={<>{r.room_type === "m.space" && tr`Space · `}{plural(r.num_joined_members, "member")}{r.topic && ` · ${r.topic.slice(0, 120)}`}</>} value={chat ? tr`Joined` : undefined}
            onClick={() => chat?.membership === "join" ? (closeModal(), openChat(r.room_id, { space: r.room_type === "m.space" }))
              : enter(() => joinByAddress(r.canonical_alias ?? r.room_id, [ds || client.getDomain()!]), { label: tr`Joining ${name}…`, space: r.room_type === "m.space" })} />;
        })}
      </Section>
      {state === "loading" && <div className="center"><Spinner size={22} /></div>}
      {state === "error" && <p className="error-text center">{tr`Couldn't load that server's directory`}</p>}
      {state === "idle" && !rooms.length && <p className="muted center">{tr`No public chats found`}</p>}
      {state === "idle" && next && <Button variant="plain" onClick={() => void load(next)}>{tr`Show more`}</Button>}
    </SheetPage>
  );
}
