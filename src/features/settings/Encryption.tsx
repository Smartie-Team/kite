import { plural, tr } from "@/i18n";
import { useClient } from "@/matrix/client";
import { createMissingRecoveryKey, createRecoveryKey, canMakeKey, setUpEncryption, startSelfVerification, useCryptoStore } from "@/matrix/crypto";
import { copyText } from "@/platform";
import { confirmDialog } from "@/ui/confirm";
import { useAsync } from "@/ui/hooks";
import { Row, Section } from "@/ui/kit";
import { attempt, openModal, toast } from "@/ui/store";
import { ExportKeysDialog, ImportKeysDialog } from "../crypto/KeyFile";
import { confirmReset, RecoverDialog } from "../crypto/Recovery";

export function Encryption() {
  const client = useClient();
  const status = useCryptoStore((s) => s.status);
  const making = useCryptoStore((s) => s.making);
  const { data } = useAsync(async () => {
    const crypto = client.getCrypto()!;
    const [backup, active, keys] = await Promise.all([crypto.getKeyBackupInfo().catch(() => null), crypto.getActiveSessionBackupVersion(), crypto.getOwnDeviceKeys()]);
    return { backup, active, fingerprint: keys.ed25519 };
  }, [status]);
  const verified = status === "ready" || status === "backup" || status === "history";
  const enterFirst = async () => {
    if (await canMakeKey(client)) return false;
    toast(tr`First enter your current recovery key. This device can't open your backup without it.`);
    openModal(<RecoverDialog />);
    return true;
  };
  return (
    <>
      <Section title={tr`This device`} footer={status === "verify" ? tr`Until you verify, old encrypted messages stay locked and others see a warning next to yours.` : status === "history" ? tr`Your server has a backup of older messages. This device can't open it without your recovery key.` : undefined}>
        <Row icon={verified ? "shield-ok" : "shield"} tile={verified ? "#34a853" : "#ff9500"} title={verified ? tr`Verified` : status === "setup" ? tr`Encryption isn't set up` : status === "unknown" ? tr`Checking…` : tr`Not verified`} />
        {status === "setup" && !making && <Row icon="key" accent title={tr`Set up encryption`} onClick={() => attempt(() => setUpEncryption(client))} />}
        {status === "verify" && <Row icon="laptop" accent title={tr`Verify with another device`} onClick={() => attempt(() => startSelfVerification(client))} />}
        {(status === "verify" || status === "history") && <Row icon="key" accent title={tr`Enter recovery key`} onClick={() => openModal(<RecoverDialog />)} />}
      </Section>
      {verified && (
        <Section title={tr`Recovery`} footer={tr`Your server stores an encrypted copy of your message keys. Only your recovery key opens it.`}>
          <Row icon="database" tile={data?.active ? "#34a853" : "#8e8e93"} title={tr`Key backup`} value={data ? (data.active ? tr`On` : tr`Off`) : ""} subtitle={data?.backup?.count !== undefined ? tr`${plural(data.backup.count, "key")} stored` : undefined} />
          {making ? <Row icon="key" title={tr`Making your recovery key…`} /> : status === "history" ? null : status === "backup" ? <Row icon="key" accent title={tr`Create a recovery key`} onClick={() => attempt(async () => void ((await enterFirst()) || (await createMissingRecoveryKey(client))))} />
            : <Row icon="refresh" accent title={tr`Replace recovery key`} onClick={() => attempt(async () => {
              if (await enterFirst()) return;
              confirmDialog({ title: tr`Replace recovery key?`, text: tr`The old key stops working. Do this if you lost it or someone may have seen it.`, confirm: tr`Replace`, onConfirm: async () => void (await createRecoveryKey(client)) });
            })} />}
        </Section>
      )}
      <Section title={tr`Key file`} footer={tr`For moving encrypted history to another app, or for a copy your server doesn't hold.`}>
        <Row icon="download" accent title={tr`Export message keys`} onClick={() => openModal(<ExportKeysDialog />)} />
        <Row icon="key" accent title={tr`Import message keys`} onClick={() => openModal(<ImportKeysDialog />)} />
      </Section>
      <Section title={tr`Details`}>
        <Row title={<span className="mono break">{client.getDeviceId()}</span>} subtitle={tr`Device ID`} />
        {data && <Row title={<span className="mono break">{data.fingerprint.match(/.{1,4}/g)?.join(" ")}</span>} subtitle={tr`Device key`} onClick={() => attempt(() => copyText(data.fingerprint), tr`Copied`)} />}
      </Section>
      {status !== "setup" && status !== "unknown" && <Section footer={tr`Only if you've lost your recovery key and all your devices.`}><Row icon="alert" danger title={tr`Reset encryption`} onClick={confirmReset} /></Section>}
    </>
  );
}
