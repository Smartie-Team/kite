import { tr } from "@/i18n";
import jsQR from "jsqr";
import QRCode from "qrcode";
import { VerificationPhase, VerificationRequestEvent, VerifierEvent, type ShowQrCodeCallbacks, type ShowSasCallbacks, type VerificationRequest, type Verifier } from "matrix-js-sdk/lib/crypto-api";
import { useEffect, useReducer, useRef, useState } from "react";
import { getClient } from "@/matrix/client";
import { refreshCryptoStatus, useCryptoStore } from "@/matrix/crypto";
import { Icon } from "@/ui/Icon";
import { Button, Dialog, Spinner } from "@/ui/kit";
import { errorText } from "@/ui/store";

const SAS = "m.sas.v1";
const QR_SHOW = "m.qr_code.show.v1";
const QR_SCAN = "m.qr_code.scan.v1";

export function VerificationHost() {
  const request = useCryptoStore((s) => s.request);
  return request ? <VerificationDialog key={request.transactionId ?? "new"} request={request} /> : null;
}

function VerificationDialog({ request }: { request: VerificationRequest }) {
  const [, render] = useReducer((n: number) => n + 1, 0);
  const [sas, setSas] = useState<ShowSasCallbacks | null>(null);
  const [reciprocate, setReciprocate] = useState<ShowQrCodeCallbacks | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [scanning, setScanning] = useState(false);
  const running = useRef<Verifier | null>(null);

  const run = (verifier: Verifier) => {
    if (running.current === verifier) return;
    running.current = verifier;
    verifier.on(VerifierEvent.ShowSas, setSas);
    verifier.on(VerifierEvent.ShowReciprocateQr, setReciprocate);
    setSas(verifier.getShowSasCallbacks());
    setReciprocate(verifier.getReciprocateQrCodeCallbacks());
    verifier.verify().catch((e: unknown) => !request.pending || setError(errorText(e)));
  };
  useEffect(() => {
    const update = () => {
      if (request.verifier) run(request.verifier);
      if (request.phase === VerificationPhase.Done) void refreshCryptoStatus(getClient());
      render();
    };
    request.on(VerificationRequestEvent.Change, update);
    update();
    return () => void request.off(VerificationRequestEvent.Change, update);
  }, [request]);

  const close = () => {
    if (request.pending) void request.cancel().catch(() => undefined);
    useCryptoStore.setState({ request: null });
  };
  const guard = (p: Promise<unknown>) => void p.catch((e: unknown) => setError(errorText(e)));
  const who = request.isSelfVerification ? tr`your other device` : request.otherUserId;
  const { phase } = request;

  let title = request.isSelfVerification ? tr`Verify device` : tr`Verify contact`;
  let body: React.ReactNode;
  let actions: React.ReactNode = <Button variant="plain" onClick={close}>{tr`Cancel`}</Button>;
  if (error || phase === VerificationPhase.Cancelled) {
    title = tr`Not verified`;
    body = <p className="dialog-text">{error ?? (request.cancellationCode === "m.mismatched_sas" ? tr`The emoji didn't match, so the connection may not be private.` : request.cancellationCode === "m.timeout" ? tr`The request timed out.` : tr`Verification was cancelled.`)}</p>;
    actions = <Button onClick={close}>{tr`Close`}</Button>;
  } else if (phase === VerificationPhase.Done) {
    title = tr`Verified`;
    body = <div className="verify-done"><Icon name="shield-ok" size={72} stroke={1.4} /><p>{request.isSelfVerification ? tr`This device is trusted. Older encrypted messages will appear as their keys arrive.` : tr`Messages with ${request.otherUserId} are confirmed private.`}</p></div>;
    actions = <Button onClick={close}>{tr`Done`}</Button>;
  } else if (reciprocate) {
    body = <p className="dialog-text">{tr`Does ${who} show a tick?`}</p>;
    actions = <><Button variant="danger" onClick={() => reciprocate.cancel()}>{tr`No`}</Button><Button onClick={() => (reciprocate.confirm(), setReciprocate(null), setConfirmed(true))}>{tr`Yes`}</Button></>;
  } else if (sas) {
    body = (
      <>
        <p className="dialog-text">{tr`Check that ${who} shows the same emoji in the same order.`}</p>
        <div className="sas">{sas.sas.emoji?.map(([emoji, name], i) => <span key={i}><b className="emoji">{emoji}</b><small>{name}</small></span>) ?? <b className="sas-numbers">{sas.sas.decimal?.join("  ")}</b>}</div>
        {confirmed && <p className="muted center"><Spinner size={16} /> {tr`Waiting for the other side…`}</p>}
      </>
    );
    actions = <><Button variant="danger" disabled={confirmed} onClick={() => sas.mismatch()}>{tr`They don't match`}</Button><Button disabled={confirmed} onClick={() => (setConfirmed(true), guard(sas.confirm()))}>{tr`They match`}</Button></>;
  } else if (phase === VerificationPhase.Requested && !request.initiatedByMe) {
    body = <p className="dialog-text">{request.isSelfVerification ? tr`Another device signed in to your account wants to be verified. Only accept if it was you.` : tr`${request.otherUserId} wants to verify that your chats are private.`}</p>;
    actions = <><Button variant="plain" onClick={close}>{tr`Decline`}</Button><Button busy={request.accepting} onClick={() => guard(request.accept())}>{tr`Accept`}</Button></>;
  } else if (phase === VerificationPhase.Ready && scanning) {
    body = <QrScanner onCode={(data) => (setScanning(false), guard(request.scanQRCode(data).then(run)))} onError={(m) => (setScanning(false), setError(m))} />;
    actions = <Button variant="plain" onClick={() => setScanning(false)}>{tr`Back`}</Button>;
  } else if (phase === VerificationPhase.Ready) {
    body = <ReadyBody request={request} onScan={() => setScanning(true)} />;
    actions = <><Button variant="plain" onClick={close}>{tr`Cancel`}</Button>{request.otherPartySupportsMethod(SAS) && <Button onClick={() => guard(request.startVerification(SAS).then(run))}>{tr`Compare emoji`}</Button>}</>;
  } else {
    body = <div className="center"><Spinner /><p className="muted">{phase === VerificationPhase.Started ? tr`Connecting…` : request.isSelfVerification ? tr`Accept the request on your other device.` : tr`Accept the request on their device.`}</p></div>;
  }
  return <Dialog title={title} onClose={close} actions={actions}>{body}</Dialog>;
}

function ReadyBody({ request, onScan }: { request: VerificationRequest; onScan: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!request.otherPartySupportsMethod(QR_SCAN)) return;
    void request.generateQRCode().then(async (data) => {
      if (!data || !canvas.current) return;
      await QRCode.toCanvas(canvas.current, [{ data: new Uint8Array(data), mode: "byte" }], { width: 220, margin: 2, errorCorrectionLevel: "L" });
      setShown(true);
    }).catch(() => undefined);
  }, [request]);
  const canScan = request.otherPartySupportsMethod(QR_SHOW) && !!navigator.mediaDevices?.getUserMedia;
  return (
    <div className="verify-ready">
      <canvas ref={canvas} hidden={!shown} aria-label={tr`Verification QR code`} />
      <p className="dialog-text">{shown ? tr`Scan this code with the other device, or compare emoji.` : tr`Compare a short list of emoji on both devices.`}</p>
      {canScan && <Button variant="tinted" onClick={onScan}><Icon name="qr" size={18} />{tr`Scan their code`}</Button>}
    </div>
  );
}

export function QrScanner({ onCode, onError }: { onCode: (data: Uint8ClampedArray, text: string) => void; onError: (message: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    let live = true;
    let stream: MediaStream | undefined;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const tick = () => {
      const v = video.current;
      if (!live || !v) return;
      if (v.readyState >= 2 && v.videoWidth) {
        canvas.width = v.videoWidth;
        canvas.height = v.videoHeight;
        ctx.drawImage(v, 0, 0);
        const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const hit = jsQR(data, width, height, { inversionAttempts: "dontInvert" });
        if (hit?.binaryData.length) return onCode(new Uint8ClampedArray(hit.binaryData), hit.data);
      }
      setTimeout(tick, 120);
    };
    navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } }).then(
      (s) => {
        stream = s;
        if (!live) return s.getTracks().forEach((t) => t.stop());
        video.current!.srcObject = s;
        void video.current!.play();
        tick();
      },
      () => live && onError(tr`Allow camera access to scan the code`),
    );
    return () => {
      live = false;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);
  return <div className="qr-scanner"><video ref={video} muted playsInline /></div>;
}
