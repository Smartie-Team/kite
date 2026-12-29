import { useEffect, useState } from "react";
import { create } from "zustand";
import { useClient } from "@/matrix/client";
import { useCryptoStore } from "@/matrix/crypto";
import { useGlobalTick } from "@/matrix/hub";
import { biometrics } from "@/platform";
import { dropCode, faceAccount, hasOwn, lockNow, turnOff, useCodes, useLock, useLocked, type Slot } from "@/lock";
import { listAccounts, type Account } from "@/matrix/session";
import { setSettings, useSettings } from "@/settings";
import { confirmDialog, promptDialog } from "@/ui/confirm";
import { AskCode, NewCode } from "../auth/Passcode";
import { Icon } from "@/ui/Icon";
import { Avatar, Button, PickRow, Row, Section, ToggleRow } from "@/ui/kit";
import { attempt, openMenu, toast, useUi } from "@/ui/store";
import { openSettings } from "./Settings";

export function Privacy() {
  const client = useClient();
  useGlobalTick();
  const s = useSettings();
  const locked = useLock((l) => l.on);
  const status = useCryptoStore((x) => x.status);
  return (
    <>
      <Section title="Security">
        <Row icon="lock" tile="#34a853" title="Passcode lock" value={locked ? "On" : "Off"} chevron onClick={() => openSettings("passcode")} />
        {locked && <Row icon="eye-off" tile="#5856d6" title="Lock now" onClick={lockNow} />}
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
/** Whoever has the phone in their hands for a moment shouldn't change it, or see which passcodes there are. */
const usePages = create<{ asked: boolean; choosing: { slot: Slot; title: string; text?: string } | null }>(() => ({ asked: false, choosing: null }));
const forget = () => usePages.setState({ asked: false, choosing: null });
useLocked.subscribe((s) => s.locked && forget());
useUi.subscribe((s, prev) => s.settingsPage !== prev.settingsPage && !["passcode", "newPasscode"].includes(s.settingsPage ?? "") && forget());
function choose(slot: Slot, title: string, text?: string): void {
  usePages.setState({ choosing: { slot, title, text } });
  openSettings("newPasscode");
}
export const NewPasscodeTitle = () => usePages((s) => s.choosing?.title ?? "Passcode");
export function NewPasscode() {
  const choosing = usePages((s) => s.choosing);
  // Locked meanwhile, so it starts from the front.
  useEffect(() => void (choosing || openSettings("passcode")), [choosing]);
  return choosing && <NewCode slot={choosing.slot} text={choosing.text} onDone={() => {
    usePages.setState({ asked: true, choosing: null });
    openSettings("passcode");
    toast("Passcode set");
  }} />;
}
export function Passcode() {
  const on = useLock((s) => s.on);
  const asked = usePages((s) => s.asked);
  if (!on) {
    return (
      <div className="code-intro">
        <span><Icon name="lock" size={44} stroke={1.6} /></span>
        <h3>Keep your chats to yourself</h3>
        <p>The passcode hides them from people who pick up this device. It isn't sent anywhere. If you forget it, you have to sign out.</p>
        <Button onClick={() => choose({ for: "main" }, "Set a passcode")}>Set a passcode</Button>
      </div>
    );
  }
  if (!asked) {
    return (
      <div className="code-page">
        <h3>Confirm your passcode</h3>
        <AskCode onAnswer={async (a) => (a.is === "main" ? usePages.setState({ asked: true }) : "Use the main passcode here")} />
      </div>
    );
  }
  return <PasscodeSettings />;
}
const nameOf = (a: Account | undefined) => a?.displayName ?? a?.userId ?? "";
function PasscodeSettings() {
  const lock = useLock();
  const codes = useCodes((s) => s.codes);
  const [bio, setBio] = useState<"face" | "touch" | "none">("none");
  useEffect(() => void biometrics.type().then(setBio), []);
  const face = bio === "face" ? "Face ID" : "Touch ID";
  const accounts = listAccounts();
  const several = accounts.length > 1;
  const keeps = accounts.find((a) => a.userId === codes?.only?.userId);
  const opened = lock.opens || hasOwn() ? nameOf(accounts.find((a) => a.userId === faceAccount())) : "Last used account";
  /** Changes or removes one that's there, or sets a new one. */
  const manage = (slot: Exclude<Slot, { for: "main" }>, isSet: boolean, set: () => void, off: string) => (at: { x: number; y: number }) =>
    openMenu([{ label: isSet ? "Change passcode" : "Set a passcode", icon: "lock", onSelect: set }, ...(isSet ? [{ label: off, icon: "close" as const, danger: true, onSelect: () => attempt(() => dropCode(slot)) }] : [])], at);
  const wipe = () => choose({ for: "wipe" }, "Delete everything", "Whoever enters this passcode deletes all accounts, messages and keys from this device. Kite does it at once, without asking. Without your recovery key you can't read your encrypted messages again.");
  const only = (a: Account) => choose({ for: "only", userId: a.userId }, `Keep only ${nameOf(a)}`, `Whoever enters this passcode opens ${a.userId} and deletes every other account from this device, with its messages and keys. Kite does it at once, without asking. If you sign out of this account, the passcode deletes everything.`);
  return (
    <>
      <Section>
        <Row icon="edit" accent title="Change passcode" onClick={() => choose({ for: "main" }, "Change passcode")} />
        <PickRow icon="timer" title="Lock automatically" value={TIMES.find(([, m]) => m === lock.autoLockMinutes)?.[0]} onPick={(at) => openMenu(TIMES.map(([label, m]) => ({ label, checked: m === lock.autoLockMinutes, onSelect: () => useLock.setState({ autoLockMinutes: m }) })), at)} />
        <Row icon="close" danger title="Turn off passcode" onClick={() => confirmDialog({ title: "Turn off the passcode?", text: codes?.wipe || codes?.only || hasOwn() ? "Your other passcodes go as well." : "Anyone who picks up this device can then read your chats.", confirm: "Turn off", danger: true, onConfirm: turnOff })} />
      </Section>
      {bio !== "none" && (
        <Section footer={several && lock.biometrics && opened !== "Last used account" ? `${face} always opens this account. For the others you enter a passcode or switch in Settings.` : undefined}>
          <ToggleRow title={`Unlock with ${face}`} checked={lock.biometrics} onChange={(v) => attempt(async () => {
            if (v && !(await biometrics.authenticate())) throw new Error(`${face} didn't work`);
            useLock.setState({ biometrics: v });
          })} />
          {lock.biometrics && several && <PickRow title={`${face} opens`} value={opened} onPick={(at) => openMenu([
            ...(hasOwn() ? [] : [{ label: "Last used account", checked: !lock.opens, onSelect: () => useLock.setState({ opens: null }) }]),
            ...accounts.map((a) => ({ label: nameOf(a), checked: opened === nameOf(a), onSelect: () => useLock.setState({ opens: a.userId }) })),
          ], at)} />}
        </Section>
      )}
      {several && (
        <Section title="Accounts" footer="An account with its own passcode opens with that one, right from the lock screen. The main passcode opens the others.">
          {accounts.map((a) => {
            const own = !!codes?.own[a.userId];
            const slot = { for: "own", userId: a.userId } as const;
            return <PickRow key={a.userId} leading={<Avatar id={a.userId} name={nameOf(a)} size={30} />} title={nameOf(a)} subtitle={a.userId} value={own ? "Own" : "Main"} onPick={manage(slot, own, () => choose(slot, `Passcode for ${nameOf(a)}`), "Use the main passcode")} />;
          })}
        </Section>
      )}
      <Section title="For emergencies" footer="These work wherever Kite asks for a passcode. Afterwards Kite looks as if it had just been installed, or as if there had only ever been the one account. They wait like any other after too many wrong attempts. Without a network the servers don't hear of it, so remove the device from another one. Calls stay in the Phone app's list.">
        <PickRow icon="trash" title="Delete everything" value={codes?.wipe ? "On" : "Off"} onPick={(at) => (codes?.wipe ? manage({ for: "wipe" }, true, wipe, "Turn off")(at) : wipe())} />
        {(several || codes?.only) && <PickRow icon="user" title="Keep only one account" subtitle={codes?.only && !keeps ? `${codes.only.userId} isn't on this device, so this deletes everything` : undefined} value={codes?.only ? nameOf(keeps) : "Off"} onPick={(at) => openMenu([
          ...accounts.map((a) => ({ label: nameOf(a), checked: codes?.only?.userId === a.userId, onSelect: () => only(a) })),
          ...(codes?.only ? [{ label: "Turn off", icon: "close" as const, danger: true, onSelect: () => attempt(() => dropCode({ for: "only", userId: codes.only!.userId })) }] : []),
        ], at)} />}
      </Section>
    </>
  );
}
