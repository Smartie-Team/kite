import { enter } from "@/features/chat/enter";
import { useState, type ReactNode } from "react";
import { addAccount, switchAccount } from "@/boot";
import { APP_NAME } from "@/config";
import { getClient, signOut, useClient } from "@/matrix/client";
import { useCryptoStore } from "@/matrix/crypto";
import { removePushers } from "@/matrix/push";
import { openSavedMessages, userLink } from "@/matrix/rooms";
import { activeAccount, listAccounts, updateAccount } from "@/matrix/session";
import { withPasswordAuth } from "@/matrix/uia";
import { copyText, isTouch, openExternal } from "@/platform";
import { useLock } from "@/settings";
import { confirmDialog } from "@/ui/confirm";
import { useAsync, useRefresh } from "@/ui/hooks";
import type { IconName } from "@/ui/Icon";
import { Avatar, Button, Dialog, Field, IconButton, PageHeader, Row, Section } from "@/ui/kit";
import { attempt, closeModal, errorText, openModal, toast, useUi } from "@/ui/store";
import { PhotoPicker } from "../compose/NewChat";
import { QrDialog } from "../info/Profile";
import { About, Licences } from "./About";
import { Appearance } from "./Appearance";
import { Data } from "./Data";
import { Devices } from "./Devices";
import { Encryption } from "./Encryption";
import { Folders } from "./Folders";
import { Notifications } from "./Notifications";
import { Blocked, Passcode, Privacy } from "./Privacy";
import { Speech } from "./Speech";
import { ShortcutsDialog } from "./Shortcuts";
import { Stickers } from "./Stickers";

const PAGES: Record<string, { title: string; body: () => ReactNode; parent?: string }> = {
  profile: { title: "Edit profile", body: () => <Profile /> },
  notifications: { title: "Notifications", body: () => <Notifications /> },
  privacy: { title: "Privacy and security", body: () => <Privacy /> },
  blocked: { title: "Blocked people", body: () => <Blocked />, parent: "privacy" },
  passcode: { title: "Passcode lock", body: () => <Passcode />, parent: "privacy" },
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

export function SettingsPageView({ page }: { page: string }) {
  const def = PAGES[page];
  if (!def) return null;
  return (
    <div className="page settings-page">
      <PageHeader title={def.title} onBack={() => openSettings(def.parent ?? null)} />
      <div className="scroll"><div className="page-column" key={page}>{def.body()}</div></div>
    </div>
  );
}

export function useOwnProfile() {
  const client = useClient();
  const account = activeAccount();
  const { data, reload } = useAsync(() => client.getProfileInfo(client.getSafeUserId()), []);
  useRefresh(reload);
  return { userId: client.getSafeUserId(), name: data?.displayname ?? account?.displayName ?? client.getUserIdLocalpart()!, avatarMxc: data?.avatar_url ?? account?.avatarMxc, reload };
}

export function SettingsList() {
  const page = useUi((s) => s.settingsPage);
  const status = useCryptoStore((s) => s.status);
  const passcode = useLock((s) => !!s.hash);
  const p = useOwnProfile();
  const others = listAccounts().filter((a) => a.userId !== p.userId);
  const nav = (id: string, title: string, icon: IconName, tile: string, value?: ReactNode) => <Row icon={icon} tile={tile} title={title} value={value} chevron selected={page === id} onClick={() => openSettings(id)} />;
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
          {others.map((a) => <Row key={a.userId} leading={<Avatar id={a.userId} name={a.displayName ?? a.userId} size={30} />} title={a.displayName ?? a.userId} subtitle={a.userId} onClick={() => switchAccount(a.userId)} />)}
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
        <Section><Row icon="logout" danger title="Sign out" onClick={() => confirmSignOut(status === "ready")} /></Section>
      </div>
    </div>
  );
}

function confirmSignOut(hasRecovery: boolean): void {
  const client = getClient();
  confirmDialog({
    title: "Sign out?",
    text: hasRecovery ? "Your chats stay on the server. You'll need your recovery key or another device to read encrypted messages when you come back." : <><b>You have no recovery key.</b> If this is your only device, you'll lose your encrypted messages for good. Set one up in Settings, Encryption first.</>,
    confirm: "Sign out",
    danger: true,
    onConfirm: async () => {
      await removePushers(client).catch(() => undefined);
      await signOut(activeAccount()!);
    },
  });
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
    setBusy(true);
    try {
      await withPasswordAuth(client, "Enter your current password", (auth) => client.setPassword(auth as never, next, others));
      closeModal();
      toast("Password changed");
    } catch (err) {
      setError(errorText(err));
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
      await withPasswordAuth(client, "Enter your password to delete your account", (auth) => client.deactivateAccount(auth, erase));
      await signOut(activeAccount()!);
    } catch (e) {
      setError(errorText(e));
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
