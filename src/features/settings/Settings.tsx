import { enter } from "@/features/chat/enter";
import { useEffect, useState, type ReactNode } from "react";
import { create } from "zustand";
import { addAccount, switchAccount } from "@/boot";
import { APP_NAME } from "@/config";
import { getClient, signOut, useClient } from "@/matrix/client";
import { useOtherCounts } from "@/matrix/counts";
import { useCryptoStore } from "@/matrix/crypto";
import { confirmSignOut } from "../crypto/Recovery";
import { removePushers } from "@/matrix/push";
import { userLink } from "@/matrix/links";
import { openSavedMessages } from "@/matrix/rooms";
import { activeAccount, listAccounts, updateAccount, type Account } from "@/matrix/session";
import { withPasswordAuth } from "@/matrix/uia";
import { copyText, isTouch, openExternal } from "@/platform";
import { groupOf, useLock } from "@/lock";
import { useAsync, useRefresh } from "@/ui/hooks";
import type { IconName } from "@/ui/Icon";
import { Avatar, Button, Dialog, Field, IconButton, PageHeader, Row, Section } from "@/ui/kit";
import { attempt, closeModal, errorText, openModal, toast, useUi } from "@/ui/store";
import { openAccount } from "../auth/enter";
import { AskCode } from "../auth/Passcode";
import { PhotoPicker } from "../compose/NewChat";
import { QrDialog } from "../info/Profile";
import { About, Licences } from "./About";
import { Appearance } from "./Appearance";
import { Data } from "./Data";
import { Devices } from "./Devices";
import { Encryption } from "./Encryption";
import { Folders } from "./Folders";
import { Notifications } from "./Notifications";
import { PasscodeFace, PasscodeHow } from "./PasscodeGuide";
import { Blocked, NewPasscode, NewPasscodeTitle, Passcode, Privacy } from "./Privacy";
import { Speech } from "./Speech";
import { ShortcutsDialog } from "./Shortcuts";
import { Stickers } from "./Stickers";

const PAGES: Record<string, { title: ReactNode; body: () => ReactNode; parent?: string }> = {
  profile: { title: "Edit profile", body: () => <Profile /> },
  notifications: { title: "Notifications", body: () => <Notifications /> },
  privacy: { title: "Privacy and security", body: () => <Privacy /> },
  blocked: { title: "Blocked people", body: () => <Blocked />, parent: "privacy" },
  passcode: { title: "Passcode lock", body: () => <Passcode />, parent: "privacy" },
  passcodeFace: { title: "", body: () => <PasscodeFace />, parent: "passcode" },
  passcodeHow: { title: "", body: () => <PasscodeHow />, parent: "passcode" },
  newPasscode: { title: <NewPasscodeTitle />, body: () => <NewPasscode />, parent: "passcode" },
  otherAccount: { title: "Switch account", body: () => <OtherAccount /> },
  encryption: { title: "Encryption", body: () => <Encryption />, parent: "privacy" },
  devices: { title: "Devices", body: () => <Devices /> },
  folders: { title: "Chat folders", body: () => <Folders /> },
  appearance: { title: "Appearance", body: () => <Appearance /> },
  data: { title: "Data and storage", body: () => <Data /> },
  speech: { title: "Speech to text", body: () => <Speech /> },
  stickers: { title: "Stickers and emoji", body: () => <Stickers /> },
  about: { title: `About ${APP_NAME}`, body: () => <About /> },
  licences: { title: "Licences", body: () => <Licences />, parent: "about" },
};
export const openSettings = (page: string | null) => useUi.setState({ settingsPage: page });
/** The page with those it was opened from. On a phone they lie on top of each other, and each swipe goes back one. */
export const settingsTrail = (page: string): string[] => {
  const parent = page === useUi.getState().settingsRoot ? undefined : PAGES[page]?.parent;
  return [...(parent ? settingsTrail(parent) : []), page];
};

export function SettingsPageView({ page }: { page: string }) {
  const def = PAGES[page];
  if (!def) return null;
  return (
    <div className="page settings-page">
      <PageHeader title={def.title} onBack={() => openSettings(settingsTrail(page).at(-2) ?? null)} />
      <div className="scroll"><div className="page-column" key={page}>{def.body()}</div></div>
    </div>
  );
}

const useProfileChanges = create<number>(() => 0);
export function useOwnProfile() {
  const client = useClient();
  const account = activeAccount();
  const { data, reload } = useAsync(() => client.getProfileInfo(client.getSafeUserId()), []);
  useRefresh(reload);
  // The list beside a page shows the same name.
  const changes = useProfileChanges();
  useEffect(() => (changes ? reload() : undefined), [changes]);
  return { userId: client.getSafeUserId(), name: data?.displayname ?? account?.displayName ?? client.getUserIdLocalpart()!, avatarMxc: data?.avatar_url ?? account?.avatarMxc, reload: () => useProfileChanges.setState((n) => n + 1, true) };
}

export function SettingsList() {
  const open = useUi((s) => s.settingsPage && settingsTrail(s.settingsPage)[0]);
  const status = useCryptoStore((s) => s.status);
  const passcode = useLock((s) => s.on);
  const elsewhere = useOtherCounts((s) => s.counts);
  const p = useOwnProfile();
  const others = listAccounts().filter((a) => a.userId !== p.userId);
  const nav = (id: string, title: string, icon: IconName, tile: string, value?: ReactNode) => <Row icon={icon} tile={tile} title={title} value={value} chevron selected={open === id} onClick={() => useUi.setState({ settingsPage: id, settingsRoot: id })} />;
  const link = userLink(p.userId);
  return (
    <div className="pane">
      <header className="list-header" data-tauri-drag-region><h1>Settings</h1><IconButton icon="qr" label="Your QR code" onClick={() => openModal(<QrDialog title={p.name} link={link} />)} /></header>
      <div className="scroll">
        <button type="button" className="me" onClick={() => openSettings("profile")}>
          <Avatar id={p.userId} name={p.name} mxc={p.avatarMxc} size={64} />
          <span><b>{p.name}</b><small>{p.userId}</small></span>
        </button>
        <Section>
          {others.map((a) => <Row key={a.userId} leading={<Avatar id={a.userId} name={a.displayName ?? a.userId} size={30} />} title={a.displayName ?? a.userId} subtitle={a.userId} value={elsewhere[a.userId] ? <span className="badge">{elsewhere[a.userId]}</span> : undefined} onClick={() => (passcode && groupOf(a.userId) !== groupOf(p.userId) ? askFor(a) : switchAccount(a.userId))} />)}
          <Row icon="plus" accent title="Add account" onClick={addAccount} />
        </Section>
        <Section>
          <Row icon="bookmark" tile="#3a78e8" title="Saved Messages" chevron onClick={() => (useUi.setState({ tab: "chats" }), enter(openSavedMessages))} />
          {nav("devices", "Devices", "laptop", "#ff9500")}
          {nav("folders", "Chat folders", "folder", "#32ade6")}
        </Section>
        <Section>
          {nav("notifications", "Notifications", "bell", "#ff3b30")}
          {nav("privacy", "Privacy and security", "lock", "#8e8e93", passcode ? "Passcode on" : undefined)}
          {nav("encryption", "Encryption", "key", "#34a853", status === "ready" ? undefined : status === "unknown" ? undefined : <span className="badge">!</span>)}
          {nav("data", "Data and storage", "database", "#34c759")}
          {nav("appearance", "Appearance", "palette", "#5856d6")}
          {nav("speech", "Speech to text", "captions", "#af52de")}
          {nav("stickers", "Stickers and emoji", "sticker", "#ff2d55")}
          {!isTouch && <Row icon="keyboard" tile="#636366" title="Keyboard shortcuts" onClick={() => openModal(<ShortcutsDialog />)} />}
        </Section>
        <Section>{nav("about", `About ${APP_NAME}`, "info", "#8e8e93", __APP_VERSION__)}</Section>
        <Section><Row icon="logout" danger title="Sign out" onClick={() => confirmSignOut(() => removePushers(getClient()))} /></Section>
      </div>
    </div>
  );
}

/** An account that opens with another passcode than this one. */
let asksFor: Account | null = null;
function askFor(account: Account): void {
  asksFor = account;
  openSettings("otherAccount");
}
function OtherAccount() {
  const account = asksFor;
  if (!account) return null;
  return (
    <div className="code-page">
      <Avatar id={account.userId} name={account.displayName ?? account.userId} size={64} />
      <h3>Passcode for {account.displayName ?? account.userId}</h3>
      <p>{account.userId}</p>
      <AskCode key={account.userId} onAnswer={async (a) => ((a.is === "own" ? a.userId : "main") === groupOf(account.userId) ? openAccount(account.userId) : "This passcode is for another account")} />
    </div>
  );
}

function Profile() {
  const client = useClient();
  const p = useOwnProfile();
  const [name, setName] = useState<string | null>(null);
  const value = name ?? p.name;
  const { data: emails } = useAsync(async () => (await client.getThreePids()).threepids, []);
  const { data: oauth } = useAsync(() => client.getAuthMetadata().catch(() => null), []);
  const save = () => attempt(async () => {
    await client.setDisplayName(value.trim());
    updateAccount(p.userId, { displayName: value.trim() });
    setName(null);
    p.reload();
  }, "Saved");
  return (
    <>
      <div className="edit-head">
        <PhotoPicker id={p.userId} name={p.name} mxc={p.avatarMxc} size={112} onPick={async (url) => (await client.setAvatarUrl(url), updateAccount(p.userId, { avatarMxc: url }), p.reload())} />
        {p.avatarMxc && <button type="button" className="link" onClick={() => attempt(async () => (await client.setAvatarUrl(""), updateAccount(p.userId, { avatarMxc: undefined }), p.reload()))}>Remove photo</button>}
      </div>
      <form className="form-block" onSubmit={(e) => (e.preventDefault(), save())}>
        <Field label="Name" value={value} maxLength={128} onChange={(e) => setName(e.target.value)} />
        {name !== null && name.trim() !== p.name && <Button type="submit" disabled={!name.trim()}>Save</Button>}
      </form>
      <Section footer="People can find and message you with this address.">
        <Row title={<span className="accent-text">{p.userId}</span>} subtitle="Matrix address" onClick={() => attempt(() => copyText(p.userId), "Copied")} />
        {emails?.map((t) => <Row key={t.address} title={t.address} subtitle={t.medium === "email" ? "Email" : "Phone"} />)}
      </Section>
      <Section title="Account">
        {oauth?.account_management_uri ? <Row icon="user" accent title="Manage account on your server's page" onClick={() => void openExternal(oauth.account_management_uri!)} /> : (
          <>
            <Row icon="key" accent title="Change password" onClick={() => openModal(<PasswordDialog />)} />
            <Row icon="trash" danger title="Delete account" onClick={() => openModal(<DeactivateDialog />)} />
          </>
        )}
      </Section>
    </>
  );
}

/** Someone who closes the question for their password knows that they did. */
const whyNot = (e: unknown) => ((e as Error)?.message === "Cancelled" ? null : errorText(e));

function PasswordDialog() {
  const client = useClient();
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [others, setOthers] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (next.length < 8) return setError("Use at least 8 characters");
    if (next !== again) return setError("The passwords don't match");
    setError(null);
    setBusy(true);
    try {
      await withPasswordAuth(client, "Enter your current password", (auth) => client.setPassword(auth as never, next, others));
      closeModal();
      toast("Password changed");
    } catch (err) {
      setError(whyNot(err));
      setBusy(false);
    }
  };
  return (
    <Dialog title="Change password">
      <form onSubmit={(e) => void submit(e)}>
        <Field label="New password" type="password" autoComplete="new-password" autoFocus value={next} onChange={(e) => setNext(e.target.value)} />
        <Field label="Repeat new password" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} error={error} />
        <label className="dialog-check"><input type="checkbox" checked={others} onChange={(e) => setOthers(e.target.checked)} /> Sign out my other devices</label>
        <div className="dialog-actions"><Button variant="plain" onClick={closeModal}>Cancel</Button><Button type="submit" busy={busy} disabled={!next}>Change</Button></div>
      </form>
    </Dialog>
  );
}
function DeactivateDialog() {
  const client = useClient();
  const [typed, setTyped] = useState("");
  const [erase, setErase] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = client.getSafeUserId();
  const run = async () => {
    setError(null);
    try {
      await signOut(() => withPasswordAuth(client, "Enter your password to delete your account", (auth) => client.deactivateAccount(auth, erase)));
    } catch (e) {
      setError(whyNot(e));
    }
  };
  return (
    <Dialog title="Delete account" actions={<><Button variant="plain" onClick={closeModal}>Cancel</Button><Button variant="danger" disabled={typed !== id} onClick={() => void run()}>Delete for good</Button></>}>
      <p className="dialog-text">You leave every chat and nobody can use {id} again, including you. This can't be undone.</p>
      <label className="dialog-check"><input type="checkbox" checked={erase} onChange={(e) => setErase(e.target.checked)} /> Ask servers to hide my old messages from new members</label>
      <Field label={`Type ${id} to confirm`} value={typed} autoCapitalize="none" autoComplete="off" onChange={(e) => setTyped(e.target.value)} error={error} />
    </Dialog>
  );
}
