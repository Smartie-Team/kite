import { plural, tr } from "@/i18n";
import type { IMyDevice } from "matrix-js-sdk";
import { useClient } from "@/matrix/client";
import { onDevicesChanged, startDeviceVerification, startSelfVerification, useCryptoStore } from "@/matrix/crypto";
import { withPasswordAuth } from "@/matrix/uia";
import { openExternal } from "@/platform";
import { confirmDialog, promptDialog } from "@/ui/confirm";
import { useAsync, useRefresh } from "@/ui/hooks";
import { Row, Section, Spinner } from "@/ui/kit";
import { attempt, openMenu, openModal, type MenuItem } from "@/ui/store";
import { fullTime } from "@/ui/time";
import { QrLoginDialog } from "../auth/QrLogin";

const INACTIVE = 90 * 86_400_000;

export function Devices() {
  const client = useClient();
  const status = useCryptoStore((s) => s.status);
  const { data, loading, error, reload } = useAsync(async () => {
    const { devices } = await client.getDevices();
    const crypto = client.getCrypto();
    const trust = await Promise.all(devices.map((d) => crypto?.getDeviceVerificationStatus(client.getSafeUserId(), d.device_id).catch(() => null)));
    return devices.map((d, i) => ({ d, encrypted: !!trust[i], verified: !!trust[i]?.crossSigningVerified })).sort((a, b) => (b.d.last_seen_ts ?? 0) - (a.d.last_seen_ts ?? 0));
  }, [status]);
  useRefresh(reload, (changed) => onDevicesChanged(client, client.getSafeUserId(), changed));
  const { data: linkable } = useAsync(async () => (await import("matrix-js-sdk/lib/rendezvous")).isSignInWithQRAvailable(client).catch(() => false), []);
  const { data: oauth } = useAsync(() => client.getAuthMetadata().catch(() => null), []);
  const manageUrl = (action: string, id?: string) => {
    const u = new URL(oauth!.account_management_uri!);
    u.searchParams.set("action", action);
    if (id) u.searchParams.set("device_id", id);
    return u.toString();
  };
  const remove = (ids: string[]) => {
    // Servers with OAuth sign-in only end sessions from their own page.
    if (oauth?.account_management_uri) return void openExternal(ids.length === 1 ? manageUrl("org.matrix.device_delete", ids[0]) : manageUrl("org.matrix.devices_list"));
    confirmDialog({
      title: ids.length === 1 ? tr`Sign out this device?` : tr`Sign out ${plural(ids.length, "device")}?`, text: <>{status !== "ready" && <p><b>{tr`This device can't restore your older messages by itself yet.`}</b> {tr`If no other device has them, they're lost. Finish Settings, Encryption first.`}</p>}<p>{ids.length === 1 ? tr`It loses access to your account and its copy of your messages.` : tr`They lose access to your account and their copy of your messages.`}</p></>, confirm: tr`Sign out`, danger: true,
      onConfirm: async () => {
        await withPasswordAuth(client, tr`Confirm your password to sign out devices`, (auth) => client.deleteMultipleDevices(ids, auth));
        reload();
      },
    });
  };
  if (error && !data) return <p className="error-text center">{error.message}</p>;
  if (!data) return <div className="center">{loading && <Spinner />}</div>;
  const mine = data.find((x) => x.d.device_id === client.getDeviceId());
  const others = data.filter((x) => x !== mine);
  const row = ({ d, encrypted, verified }: (typeof data)[number], current: boolean) => {
    const name = d.display_name || d.device_id;
    const menu = (at: { x: number; y: number }) => {
      const items: MenuItem[] = [{ label: tr`Rename`, icon: "edit", onSelect: () => promptDialog({ title: tr`Rename device`, label: tr`Name`, initial: d.display_name ?? "", onSubmit: async (v) => (await client.setDeviceDetails(d.device_id, { display_name: v }), reload()) }) }];
      if (!verified && encrypted && !current) items.push({ label: tr`Verify`, icon: "shield-ok", onSelect: () => attempt(() => startDeviceVerification(client, d.device_id)) });
      if (!verified && current) items.push({ label: tr`Verify this device`, icon: "shield-ok", onSelect: () => attempt(() => startSelfVerification(client)) });
      if (!current) items.push({ label: tr`Sign out`, icon: "logout", danger: true, separator: true, onSelect: () => remove([d.device_id]) });
      openMenu(items, at);
    };
    return (
      <div key={d.device_id} onClick={(e) => menu(e.detail ? { x: e.clientX, y: e.clientY } : (({ right, bottom }) => ({ x: right - 200, y: bottom }))(e.currentTarget.getBoundingClientRect()))}>
        <Row icon={iconFor(d)} tile={verified ? "#34a853" : encrypted ? "#ff9500" : "#8e8e93"} title={name} subtitle={<>{verified ? tr`Verified` : encrypted ? tr`Not verified` : tr`No encryption`} · {current ? tr`online now` : d.last_seen_ts ? fullTime(d.last_seen_ts) : tr`never seen`}{d.last_seen_ip && ` · ${d.last_seen_ip}`}</>} chevron onClick={() => undefined} />
      </div>
    );
  };
  const stale = others.filter((x) => (x.d.last_seen_ts ?? 0) < Date.now() - INACTIVE);
  return (
    <>
      {linkable && <Section footer={tr`Sign in on a new device by scanning a code. It gets your encrypted history too.`}><Row icon="qr" accent title={tr`Link a device`} onClick={() => openModal(<QrLoginDialog client={client} onDone={reload} />)} /></Section>}
      {mine && <Section title={tr`This device`}>{row(mine, true)}{others.length > 0 && <Row icon="logout" danger title={tr`Sign out all other devices`} onClick={() => remove(others.map((x) => x.d.device_id))} />}</Section>}
      {others.length > 0 && <Section title={tr`Other devices`} footer={tr`Verify devices you recognise. Sign out any you don't.`}>{others.map((x) => row(x, false))}</Section>}
      {stale.length > 1 && <Section><Row icon="clock" danger title={tr`Sign out ${plural(stale.length, "device")} unused for 90 days`} onClick={() => remove(stale.map((x) => x.d.device_id))} /></Section>}
    </>
  );
}
const iconFor = (d: IMyDevice) => (/iphone|android|ios|mobile|phone/i.test(d.display_name ?? "") ? "phone" as const : /web|chrome|firefox|safari|edge/i.test(d.display_name ?? "") ? "globe" as const : "laptop" as const);
