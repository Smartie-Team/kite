import { tr } from "@/i18n";
import { useEffect } from "react";
import { useClient } from "@/matrix/client";
import { useCryptoStore } from "@/matrix/crypto";
import { useGlobalTick } from "@/matrix/hub";
import { biometrics } from "@/platform";
import { dropCode, faceAccount, hasOwn, lockNow, turnOff, useCodes, useLock, type Slot } from "@/lock";
import { listAccounts } from "@/matrix/session";
import { setSettings, useSettings } from "@/settings";
import { confirmDialog, promptDialog } from "@/ui/confirm";
import { AskCode, NewCode } from "../auth/Passcode";
import { Avatar, Button, PickRow, Row, Section, ToggleRow } from "@/ui/kit";
import { attempt, openMenu } from "@/ui/store";
import { PasscodeIntro, useBiometrics } from "./PasscodeGuide";
import { advance, choose, chooseOnly, chooseWipe, nameOf, usePages } from "./passcodeFlow";
import { openSettings } from "./Settings";

export function Privacy() {
  const client = useClient();
  useGlobalTick();
  const s = useSettings();
  const locked = useLock((l) => l.on);
  const status = useCryptoStore((x) => x.status);
  return (
    <>
      <Section title={tr`Security`}>
        <Row icon="lock" tile="#34a853" title={tr`Passcode lock`} value={locked ? tr`On` : tr`Off`} chevron onClick={() => openSettings("passcode")} />
        {locked && <Row icon="eye-off" tile="#5856d6" title={tr`Lock now`} onClick={lockNow} />}
        <Row icon="key" tile="#3a78e8" title={tr`Encryption`} value={status === "ready" ? tr`Ready` : status === "unknown" ? "" : tr`Needs attention`} chevron onClick={() => openSettings("encryption")} />
        <Row icon="laptop" tile="#ff9500" title={tr`Devices`} chevron onClick={() => openSettings("devices")} />
        <Row icon="close" tile="#ff3b30" title={tr`Blocked people`} value={client.getIgnoredUsers().length} chevron onClick={() => openSettings("blocked")} />
      </Section>
      <Section title={tr`What others see`} footer={tr`With read receipts off, senders don't see when you read their messages. Your own devices still stay in step, and these choices apply to all of them.`}>
        <ToggleRow title={tr`Online status and last seen`} checked={s.sharePresence} onChange={(v) => setSettings({ sharePresence: v })} />
        <ToggleRow title={tr`Read receipts`} checked={s.sendReadReceipts} onChange={(v) => setSettings({ sendReadReceipts: v })} />
        <ToggleRow title={tr`Typing`} checked={s.sendTyping} onChange={(v) => setSettings({ sendTyping: v })} />
      </Section>
      <Section title={tr`Link previews and maps`} footer={tr`Your homeserver fetches previews. In encrypted chats that tells it which links you were sent. Maps load from OpenFreeMap.`}>
        <ToggleRow title={tr`Link previews`} checked={s.linkPreviews} onChange={(v) => setSettings({ linkPreviews: v })} />
        <ToggleRow title={tr`In encrypted chats too`} checked={s.linkPreviews && s.linkPreviewsEncrypted} onChange={(v) => setSettings({ linkPreviewsEncrypted: v, ...(v ? { linkPreviews: true } : {}) })} />
        <ToggleRow title={tr`Load maps`} checked={s.loadMaps} onChange={(v) => setSettings({ loadMaps: v })} />
      </Section>
    </>
  );
}

export function Blocked() {
  const client = useClient();
  useGlobalTick();
  const list = client.getIgnoredUsers();
  return (
    <Section footer={tr`You don't see messages or invitations from people you block. They aren't told.`}>
      {list.map((id) => <Row key={id} leading={<Avatar id={id} name={client.getUser(id)?.displayName ?? id} size={40} />} title={client.getUser(id)?.displayName ?? id} subtitle={id} value={<Button variant="tinted" onClick={() => attempt(() => client.setIgnoredUsers(client.getIgnoredUsers().filter((u) => u !== id)), tr`Unblocked`)}>{tr`Unblock`}</Button>} />)}
      <Row icon="plus" accent title={tr`Block someone`} onClick={() => promptDialog({ title: tr`Block someone`, label: tr`Matrix address`, confirm: tr`Block`, onSubmit: async (id) => {
        if (!/^@[^:\s]+:\S+$/.test(id)) throw new Error(tr`Enter a full address, like @name:server.org`);
        await client.setIgnoredUsers([...new Set([...client.getIgnoredUsers(), id])]);
      } })} />
    </Section>
  );
}

const TIMES: [string, number][] = [[tr`Immediately`, 0], [tr`After 1 minute`, 1], [tr`After 5 minutes`, 5], [tr`After 1 hour`, 60]];
export const NewPasscodeTitle = () => usePages((s) => s.choosing?.title ?? tr`Passcode`);
export function NewPasscode() {
  const choosing = usePages((s) => s.choosing);
  // Locked meanwhile, so it starts from the front.
  useEffect(() => void (choosing || openSettings("passcode")), [choosing]);
  const account = listAccounts().find((a) => a.userId === choosing?.opens);
  return choosing && <NewCode key={JSON.stringify(choosing.slot)} slot={choosing.slot} account={account && <span className="code-account"><Avatar id={account.userId} name={nameOf(account)} size={34} /><span><b dir="auto">{nameOf(account)}</b><small>{account.userId}</small></span></span>} text={choosing.text} onDone={advance} />;
}
export function Passcode() {
  const on = useLock((s) => s.on);
  const asked = usePages((s) => s.asked);
  if (!on) {
    return <PasscodeIntro />;
  }
  if (!asked) {
    return (
      <div className="code-page">
        <h3>{tr`Confirm your passcode`}</h3>
        <AskCode onAnswer={async (a) => (a.is === "main" ? usePages.setState({ asked: true }) : tr`Use the main passcode here`)} />
      </div>
    );
  }
  return <PasscodeSettings />;
}
function PasscodeSettings() {
  const lock = useLock();
  const codes = useCodes((s) => s.codes);
  const { bio, face } = useBiometrics();
  const accounts = listAccounts();
  const several = accounts.length > 1;
  const keeps = accounts.find((a) => a.userId === codes?.only?.userId);
  const last = !lock.opens && !hasOwn();
  const opened = !last ? nameOf(accounts.find((a) => a.userId === faceAccount())) : tr`Last used account`;
  /** Changes or removes one that's there, or sets a new one. */
  const manage = (slot: Exclude<Slot, { for: "main" }>, isSet: boolean, set: () => void, off: string) => (at: { x: number; y: number }) =>
    openMenu([{ label: isSet ? tr`Change passcode` : tr`Set a passcode`, icon: "lock", onSelect: set }, ...(isSet ? [{ label: off, icon: "close" as const, danger: true, onSelect: () => attempt(() => dropCode(slot)) }] : [])], at);
  return (
    <>
      <Section>
        <Row icon="edit" accent title={tr`Change passcode`} onClick={() => choose({ for: "main" }, tr`Change passcode`)} />
        <Row icon="info" title={tr`How it works`} chevron onClick={() => openSettings("passcodeHow")} />
        <PickRow icon="timer" title={tr`Lock automatically`} value={TIMES.find(([, m]) => m === lock.autoLockMinutes)?.[0]} onPick={(at) => openMenu(TIMES.map(([label, m]) => ({ label, checked: m === lock.autoLockMinutes, onSelect: () => useLock.setState({ autoLockMinutes: m }) })), at)} />
        <Row icon="close" danger title={tr`Turn off passcode`} onClick={() => confirmDialog({ title: tr`Turn off the passcode?`, text: codes?.wipe || codes?.only || hasOwn() ? tr`Your other passcodes go as well.` : tr`Anyone who picks up this device can then read your chats.`, confirm: tr`Turn off`, danger: true, onConfirm: turnOff })} />
      </Section>
      {bio !== "none" && (
        <Section footer={several && lock.biometrics && !last ? tr`${face} always opens this account. For the others you enter a passcode or switch in Settings.` : undefined}>
          <ToggleRow title={tr`Unlock with ${face}`} checked={lock.biometrics} onChange={(v) => attempt(async () => {
            if (v && !(await biometrics.authenticate())) throw new Error(tr`${face} didn't work`);
            useLock.setState({ biometrics: v });
          })} />
          {lock.biometrics && several && <PickRow title={tr`${face} opens`} value={opened} onPick={(at) => openMenu([
            ...(hasOwn() ? [] : [{ label: tr`Last used account`, checked: !lock.opens, onSelect: () => useLock.setState({ opens: null }) }]),
            ...accounts.map((a) => ({ label: a.userId, checked: !last && a.userId === faceAccount(), onSelect: () => useLock.setState({ opens: a.userId }) })),
          ], at)} />}
        </Section>
      )}
      {several && (
        <Section title={tr`Accounts`} footer={tr`An account with its own passcode opens with that one, right from the lock screen. The main passcode opens the others.`}>
          {accounts.map((a) => {
            const own = !!codes?.own[a.userId];
            const slot = { for: "own", userId: a.userId } as const;
            return <PickRow key={a.userId} leading={<Avatar id={a.userId} name={nameOf(a)} size={30} />} title={nameOf(a)} subtitle={a.userId} value={own ? tr`Own` : tr`Main`} onPick={manage(slot, own, () => choose(slot, tr`Passcode for ${nameOf(a)}`), tr`Use the main passcode`)} />;
          })}
        </Section>
      )}
      <Section title={tr`For emergencies`} footer={tr`These work wherever Kite asks for a passcode. Afterwards Kite looks as if it had just been installed, or as if there had only ever been the one account. They wait like any other after too many wrong attempts. Without a network the servers don't hear of it, so remove the device from another one. Calls stay in the Phone app's list.`}>
        <PickRow icon="trash" title={tr`Delete everything`} value={codes?.wipe ? tr`On` : tr`Off`} onPick={(at) => (codes?.wipe ? manage({ for: "wipe" }, true, () => chooseWipe(), tr`Turn off`)(at) : chooseWipe())} />
        {(several || codes?.only) && <PickRow icon="user" title={tr`Keep only one account`} subtitle={codes?.only && !keeps ? tr`${codes.only.userId} isn't on this device, so this deletes everything` : undefined} value={codes?.only ? nameOf(keeps) : tr`Off`} onPick={(at) => openMenu([
          ...accounts.map((a) => ({ label: a.userId, checked: codes?.only?.userId === a.userId, onSelect: () => chooseOnly(a) })),
          ...(codes?.only ? [{ label: tr`Turn off`, icon: "close" as const, danger: true, onSelect: () => attempt(() => dropCode({ for: "only", userId: codes.only!.userId })) }] : []),
        ], at)} />}
      </Section>
    </>
  );
}
