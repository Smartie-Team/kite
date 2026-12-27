import { useClient } from "@/matrix/client";
import { createMissingRecoveryKey, createRecoveryKey, opensBackup, setUpEncryption, startSelfVerification, useCryptoStore } from "@/matrix/crypto";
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
  const { data } = useAsync(async () => {
    const crypto = client.getCrypto()!;
    const [backup, active, keys] = await Promise.all([crypto.getKeyBackupInfo().catch(() => null), crypto.getActiveSessionBackupVersion(), crypto.getOwnDeviceKeys()]);
    return { backup, active, fingerprint: keys.ed25519 };
  }, [status]);
  const verified = status === "ready" || status === "backup";
  return (
    <>
      <Section title="This device" footer={status === "verify" ? "Until you verify, old encrypted messages stay locked and others see a warning next to yours." : undefined}>
        <Row icon={verified ? "shield-ok" : "shield"} tile={verified ? "#34a853" : "#ff9500"} title={verified ? "Verified" : status === "setup" ? "Encryption isn't set up" : status === "unknown" ? "Checking…" : "Not verified"} />
        {status === "setup" && <Row icon="key" accent title="Set up encryption" onClick={() => attempt(() => setUpEncryption(client))} />}
        {status === "verify" && <Row icon="laptop" accent title="Verify with another device" onClick={() => attempt(() => startSelfVerification(client))} />}
        {status === "verify" && <Row icon="key" accent title="Enter recovery key" onClick={() => openModal(<RecoverDialog />)} />}
      </Section>
      {verified && (
        <Section title="Recovery" footer="Your server stores an encrypted copy of your message keys. Only your recovery key opens it.">
          <Row icon="database" tile={data?.active ? "#34a853" : "#8e8e93"} title="Key backup" value={data ? (data.active ? "On" : "Off") : ""} subtitle={data?.backup?.count !== undefined ? `${data.backup.count.toLocaleString()} keys stored` : undefined} />
          {status === "backup" ? <Row icon="key" accent title="Create a recovery key" onClick={() => attempt(() => createMissingRecoveryKey(client))} />
            : <Row icon="refresh" accent title="Replace recovery key" onClick={() => attempt(async () => {
              if (!(await opensBackup(client))) return toast("First enter your current recovery key. This device can't open your backup without it."), openModal(<RecoverDialog />);
              confirmDialog({ title: "Replace recovery key?", text: "The old key stops working. Do this if you lost it or someone may have seen it.", confirm: "Replace", onConfirm: async () => void (await createRecoveryKey(client)) });
            })} />}
        </Section>
      )}
      <Section title="Key file" footer="For moving encrypted history to another app, or for a copy your server doesn't hold.">
        <Row icon="download" accent title="Export message keys" onClick={() => openModal(<ExportKeysDialog />)} />
        <Row icon="key" accent title="Import message keys" onClick={() => openModal(<ImportKeysDialog />)} />
      </Section>
      <Section title="Details">
        <Row title={<span className="mono break">{client.getDeviceId()}</span>} subtitle="Device ID" />
        {data && <Row title={<span className="mono break">{data.fingerprint.match(/.{1,4}/g)?.join(" ")}</span>} subtitle="Device key" onClick={() => attempt(() => copyText(data.fingerprint), "Copied")} />}
      </Section>
      {status !== "setup" && status !== "unknown" && <Section footer="Only if you've lost your recovery key and all your devices."><Row icon="alert" danger title="Reset encryption" onClick={confirmReset} /></Section>}
    </>
  );
}
