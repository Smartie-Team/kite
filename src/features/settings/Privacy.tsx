import { useEffect, useState } from "react";
import { useClient } from "@/matrix/client";
import { useCryptoStore } from "@/matrix/crypto";
import { useGlobalTick } from "@/matrix/hub";
import { biometrics } from "@/platform";
import { hashPasscode, setSettings, useLock, useSettings } from "@/settings";
import { useLocked } from "@/shortcuts";
import { promptDialog } from "@/ui/confirm";
import { Avatar, Button, Dialog, Field, PickRow, Row, Section, ToggleRow } from "@/ui/kit";
import { attempt, closeModal, openMenu, openModal, toast } from "@/ui/store";
import { openSettings } from "./Settings";

export function Privacy() {
  const client = useClient();
  useGlobalTick();
  const s = useSettings();
  const locked = useLock((l) => !!l.hash);
  const status = useCryptoStore((x) => x.status);
  return (
    <>
      <Section title="Security">
        <Row icon="lock" tile="#34a853" title="Passcode lock" value={locked ? "On" : "Off"} chevron onClick={() => openSettings("passcode")} />
        <Row icon="key" tile="#3a78e8" title="Encryption" value={status === "ready" ? "Ready" : status === "unknown" ? "" : "Needs attention"} chevron onClick={() => openSettings("encryption")} />
        <Row icon="laptop" tile="#ff9500" title="Devices" chevron onClick={() => openSettings("devices")} />
        <Row icon="close" tile="#ff3b30" title="Blocked people" value={client.getIgnoredUsers().length} chevron onClick={() => openSettings("blocked")} />
      </Section>
      <Section title="What others see" footer="With read receipts off, senders don't see when you read their messages. Your own devices still stay in step, and these choices apply to all of them.">
        <ToggleRow title="Online status and last seen" checked={s.sharePresence} onChange={(v) => setSettings({ sharePresence: v })} />
        <ToggleRow title="Read receipts" checked={s.sendReadReceipts} onChange={(v) => setSettings({ sendReadReceipts: v })} />
        <ToggleRow title="Typing" checked={s.sendTyping} onChange={(v) => setSettings({ sendTyping: v })} />
      </Section>
      <Section title="Link previews and maps" footer="Your homeserver fetches previews. In encrypted chats that tells it which links you were sent. Maps load from OpenFreeMap.">
        <ToggleRow title="Link previews" checked={s.linkPreviews} onChange={(v) => setSettings({ linkPreviews: v })} />
        <ToggleRow title="In encrypted chats too" checked={s.linkPreviews && s.linkPreviewsEncrypted} onChange={(v) => setSettings({ linkPreviewsEncrypted: v, ...(v ? { linkPreviews: true } : {}) })} />
        <ToggleRow title="Load maps" checked={s.loadMaps} onChange={(v) => setSettings({ loadMaps: v })} />
      </Section>
    </>
  );
}

export function Blocked() {
  const client = useClient();
  useGlobalTick();
  const list = client.getIgnoredUsers();
  return (
    <Section footer="You don't see messages or invitations from people you block. They aren't told.">
      {list.map((id) => <Row key={id} leading={<Avatar id={id} name={client.getUser(id)?.displayName ?? id} size={40} />} title={client.getUser(id)?.displayName ?? id} subtitle={id} value={<Button variant="tinted" onClick={() => attempt(() => client.setIgnoredUsers(client.getIgnoredUsers().filter((u) => u !== id)), "Unblocked")}>Unblock</Button>} />)}
      <Row icon="plus" accent title="Block someone" onClick={() => promptDialog({ title: "Block someone", label: "Matrix address", confirm: "Block", onSubmit: async (id) => {
        if (!/^@[^:\s]+:\S+$/.test(id)) throw new Error("Enter a full address, like @name:server.org");
        await client.setIgnoredUsers([...new Set([...client.getIgnoredUsers(), id])]);
      } })} />
    </Section>
  );
}

const TIMES: [string, number][] = [["Immediately", 0], ["After 1 minute", 1], ["After 5 minutes", 5], ["After 1 hour", 60]];
export function Passcode() {
  const lock = useLock();
  const [bio, setBio] = useState<"face" | "touch" | "none">("none");
  useEffect(() => void biometrics.type().then(setBio), []);
  const name = bio === "face" ? "Face ID" : "Touch ID";
  return (
    <Section footer="The passcode hides your chats from people who pick up this device. It isn't sent anywhere. If you forget it, you have to sign out.">
      {!lock.hash ? <Row icon="lock" accent title="Set a passcode" onClick={() => openModal(<PasscodeDialog />)} /> : (
        <>
          <Row icon="lock" accent title="Lock now" onClick={() => useLocked.setState({ locked: true })} />
          <Row icon="edit" accent title="Change passcode" onClick={() => openModal(<PasscodeDialog />)} />
          <PickRow icon="timer" title="Lock automatically" value={TIMES.find(([, m]) => m === lock.autoLockMinutes)?.[0]} onPick={(at) => openMenu(TIMES.map(([label, m]) => ({ label, checked: m === lock.autoLockMinutes, onSelect: () => useLock.setState({ autoLockMinutes: m }) })), at)} />
          {bio !== "none" && <ToggleRow title={`Unlock with ${name}`} checked={lock.biometrics} onChange={(v) => attempt(async () => {
            if (v && !(await biometrics.authenticate())) throw new Error(`${name} didn't work`);
            useLock.setState({ biometrics: v });
          })} />}
          <Row icon="close" danger title="Turn off passcode" onClick={() => promptDialog({ title: "Turn off passcode", label: "Current passcode", type: "password", confirm: "Turn off", onSubmit: async (code) => {
            if ((await hashPasscode(code, lock.salt)) !== lock.hash) throw new Error("Wrong passcode");
            useLock.setState({ hash: null, salt: "", biometrics: false });
          } })} />
        </>
      )}
    </Section>
  );
}
function PasscodeDialog() {
  const lock = useLock();
  const [old, setOld] = useState("");
  const [code, setCode] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (lock.hash && (await hashPasscode(old, lock.salt)) !== lock.hash) return setError("The current passcode is wrong");
    if (code.length < 4) return setError("Use at least 4 characters");
    if (code !== again) return setError("The passcodes don't match");
    const salt = crypto.randomUUID();
    useLock.setState({ hash: await hashPasscode(code, salt), salt });
    closeModal();
    toast("Passcode set");
  };
  return (
    <Dialog title={lock.hash ? "Change passcode" : "Set a passcode"}>
      <form onSubmit={(e) => void submit(e)}>
        {lock.hash && <Field label="Current passcode" type="password" value={old} autoFocus onChange={(e) => setOld(e.target.value)} />}
        <Field label="New passcode" type="password" inputMode="numeric" value={code} autoFocus={!lock.hash} onChange={(e) => setCode(e.target.value)} />
        <Field label="Repeat passcode" type="password" inputMode="numeric" value={again} onChange={(e) => setAgain(e.target.value)} error={error} />
        <div className="dialog-actions"><Button variant="plain" onClick={closeModal}>Cancel</Button><Button type="submit" disabled={!code}>Save</Button></div>
      </form>
    </Dialog>
  );
}
