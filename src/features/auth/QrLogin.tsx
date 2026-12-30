import { tr, translate } from "@/i18n";
import { trx } from "@/ui/trx";
import type { MatrixClient } from "matrix-js-sdk";
import QRCode from "qrcode";
import { useEffect, useRef, useState } from "react";
import type { QrUi } from "@/matrix/qrLogin";
import { isTouch, openExternal } from "@/platform";
import { Icon } from "@/ui/Icon";
import { Button, Dialog, Field, Spinner } from "@/ui/kit";
import { closeModal } from "@/ui/store";
import { QrScanner } from "../crypto/Verification";

type Stage =
  | { kind: "scan" }
  | { kind: "loading"; text?: string }
  | { kind: "show"; data: Uint8Array }
  | { kind: "check"; digits: string; userCode?: string }
  | { kind: "ask"; digits: string; next: () => void }
  | { kind: "approve"; url: string; next: () => void }
  | { kind: "wait-approval"; userCode?: string }
  | { kind: "done" }
  | { kind: "error"; message: string };

interface Props {
  /** Set on a signed-in device. Without it, this device is the one signing in. */
  client?: MatrixClient;
  /** Where a new device can leave its code for the other one to find. */
  baseUrl?: string;
  onDone: () => void;
}

export function QrLoginDialog({ client, baseUrl, onDone }: Props) {
  const canScan = !!navigator.mediaDevices?.getUserMedia;
  const canShow = !!client || !!baseUrl;
  // The phone usually holds the camera, so it scans what the computer shows.
  const [mode, setMode] = useState<"show" | "scan">(canShow && !(isTouch && canScan) ? "show" : "scan");
  const [stage, setStage] = useState<Stage>({ kind: "loading" });
  const [round, setRound] = useState(0);
  const abort = useRef<AbortController | null>(null);

  const start = (scanned: Uint8Array | null) => {
    abort.current?.abort();
    const { signal } = (abort.current = new AbortController());
    const set = (s: Stage) => signal.aborted || setStage(s);
    const step = (make: (next: () => void) => Stage) => new Promise<void>((next) => set(make(next)));
    const ui: QrUi = {
      showCode: (data) => set({ kind: "show", data }),
      showCheck: (digits) => set({ kind: "check", digits }),
      askCheck: (digits) => step((next) => ({ kind: "ask", digits, next })),
      askApproval: (url) => step((next) => ({ kind: "approve", url, next })),
      // A device that scanned still has to show its two digits until they are typed.
      waitForApproval: (userCode) => signal.aborted || setStage((s) => (s.kind === "check" ? { ...s, userCode } : { kind: "wait-approval", userCode })),
      waiting: () => set({ kind: "loading", text: client ? tr`Waiting for the new device…` : tr`Fetching your encryption keys…` }),
    };
    set({ kind: "loading" });
    void (async () => {
      const qr = await import("@/matrix/qrLogin");
      if (signal.aborted) return;
      try {
        await (client ? qr.linkDevice(client, scanned, ui, signal) : qr.signInWithQr(scanned ? { scanned } : { baseUrl: baseUrl! }, ui, signal));
      } catch (e) {
        return set({ kind: "error", message: qr.qrErrorText(e) });
      }
      if (signal.aborted) return;
      abort.current = null;
      if (client) return set({ kind: "done" });
      closeModal();
      onDone();
    })();
  };
  useEffect(() => {
    if (mode === "scan") setStage({ kind: "scan" });
    else start(null);
    return () => abort.current?.abort();
  }, [mode, round]);

  const close = () => (closeModal(), stage.kind === "done" && onDone());
  const other = client ? "new device" : "signed-in device";
  const choosing = stage.kind === "scan" || stage.kind === "show";
  let actions = <Button variant="plain" onClick={close}>{tr`Cancel`}</Button>;
  if (stage.kind === "done") actions = <Button onClick={close}>{tr`Done`}</Button>;
  if (stage.kind === "error") actions = <><Button variant="plain" onClick={close}>{tr`Close`}</Button><Button onClick={() => setRound(round + 1)}>{tr`Try again`}</Button></>;
  if (stage.kind === "approve") actions = <><Button variant="plain" onClick={close}>{tr`Cancel`}</Button><Button onClick={() => (void openExternal(stage.url), stage.next())}>{tr`Continue`}</Button></>;
  return (
    <Dialog title={client ? tr`Link a device` : tr`Sign in with a QR code`} onClose={close} actions={actions}>
      <div className="qr-login">
        {choosing && canShow && canScan && (
          <div className="qr-tabs">
            <Button variant={mode === "show" ? "tinted" : "plain"} aria-pressed={mode === "show"} onClick={() => setMode("show")}>{tr`Show a code`}</Button>
            <Button variant={mode === "scan" ? "tinted" : "plain"} aria-pressed={mode === "scan"} onClick={() => setMode("scan")}>{tr`Scan a code`}</Button>
          </div>
        )}
        {stage.kind === "scan" && (canScan ? (
          <>
            <QrScanner onCode={(data) => start(new Uint8Array(data))} onError={(message) => setStage({ kind: "error", message })} />
            <p className="dialog-text">{client ? tr`On the new device, open Kite, choose Sign in with a QR code and show its code.` : tr`On a device where you're signed in, open Settings, Devices, Link a device.`}</p>
          </>
        ) : <p className="dialog-text">{tr`This device has no camera. Choose a homeserver first, then come back to show a code instead.`}</p>)}
        {stage.kind === "show" && <><Code data={stage.data} /><p className="dialog-text">{client ? tr`On the new device, choose Sign in with a QR code and scan this.` : tr`On your signed-in device, open Settings, Devices, Link a device and scan this.`}</p></>}
        {stage.kind === "loading" && <div className="center"><Spinner />{stage.text && <p className="muted">{stage.text}</p>}</div>}
        {stage.kind === "check" && <><p className="dialog-text">{translate(`Type this number on the ${other}.`)}</p><b className="qr-digits" data-testid="digits">{stage.digits}</b>{stage.userCode && <UserCode code={stage.userCode} />}</>}
        {stage.kind === "ask" && <AskDigits key={stage.digits} other={other} digits={stage.digits} onRight={() => (setStage({ kind: "loading" }), stage.next())} onWrong={() => (abort.current?.abort(), setStage({ kind: "error", message: tr`The numbers don't match, so the connection may not be private. Start again.` }))} />}
        {stage.kind === "approve" && <p className="dialog-text">{tr`Your homeserver opens a page where you approve the new device. Only continue if you're holding it now.`}</p>}
        {stage.kind === "wait-approval" && <div className="center"><Spinner /><p className="muted">{tr`Approve the sign-in on your other device.`}</p>{stage.userCode && <UserCode code={stage.userCode} />}</div>}
        {stage.kind === "done" && <div className="verify-done"><Icon name="shield-ok" size={72} stroke={1.4} /><p>{tr`The new device is signed in, and your message keys are on their way to it. Check that it shows your older messages before you sign out of this one.`}</p></div>}
        {stage.kind === "error" && <p className="error-text" role="alert">{stage.message}</p>}
      </div>
    </Dialog>
  );
}

const UserCode = ({ code }: { code: string }) => <p className="dialog-text">{trx`If the approval page asks for a code, enter ${<b className="mono" data-testid="user-code">{code}</b>}`}</p>;

function Code({ data }: { data: Uint8Array }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => void QRCode.toCanvas(canvas.current!, [{ data, mode: "byte" }], { width: 240, margin: 2, errorCorrectionLevel: "Q" }), [data]);
  return <canvas ref={canvas} aria-label={tr`Sign-in QR code`} />;
}

function AskDigits({ other, digits, onRight, onWrong }: { other: string; digits: string; onRight: () => void; onWrong: () => void }) {
  const [value, setValue] = useState("");
  const change = (v: string) => {
    const typed = v.replace(/\D/g, "").slice(0, digits.length);
    setValue(typed);
    // One guess only: a stranger in the middle would get one chance in a hundred.
    if (typed.length === digits.length) (typed === digits ? onRight : onWrong)();
  };
  return (
    <>
      <p className="dialog-text">{translate(`Type the number the ${other} shows.`)}</p>
      <Field label={tr`Two-digit number`} inputMode="numeric" autoComplete="off" autoFocus value={value} onChange={(e) => change(e.target.value)} />
    </>
  );
}
