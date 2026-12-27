import { CallState } from "matrix-js-sdk/lib/webrtc/call";
import { useEffect, useRef, useState } from "react";
import { answerCall, endCall, toggleCamera, toggleMic, toggleScreenShare, useCall } from "@/matrix/calls";
import { useChat } from "@/matrix/rooms";
import { Icon, type IconName } from "@/ui/Icon";
import { Avatar, IconButton } from "@/ui/kit";
import { attempt } from "@/ui/store";
import { duration } from "@/ui/time";

export function CallButton({ icon, label, on, danger, accept, onClick }: { icon: IconName; label: string; on?: boolean; danger?: boolean; accept?: boolean; onClick: () => void }) {
  return (
    <button type="button" className="call-btn" data-on={on || undefined} data-danger={danger || undefined} data-accept={accept || undefined} aria-label={label} onClick={onClick}>
      <span><Icon name={icon} size={26} /></span>{label}
    </button>
  );
}
export function CallTimer({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return <span className="call-timer">{duration(now - since)}</span>;
}

function Stream({ stream, muted, className, audioOnly }: { stream: MediaStream; muted?: boolean; className?: string; audioOnly?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream;
    void ref.current?.play().catch(() => undefined);
  }, [stream]);
  return <video ref={ref} autoPlay playsInline muted={muted} className={className} hidden={audioOnly} />;
}

const STATUS: Partial<Record<CallState, string>> = {
  [CallState.WaitLocalMedia]: "Starting…",
  [CallState.CreateOffer]: "Requesting…",
  [CallState.InviteSent]: "Ringing…",
  [CallState.CreateAnswer]: "Connecting…",
  [CallState.Connecting]: "Connecting…",
};

export function CallScreen() {
  const { call, state, incoming, video, minimized, connectedAt } = useCall();
  const chat = useChat(call?.roomId);
  if (!call) return null;
  const name = chat?.name ?? call.getOpponentMember()?.name ?? "Call";
  const avatar = <Avatar id={chat?.peerId ?? call.roomId} name={name} mxc={chat?.avatarMxc} size={minimized ? 28 : 132} />;
  const remote = call.remoteUsermediaFeed;
  const screen = call.remoteScreensharingFeed;
  // The feed exists while it rings, but stays black until the call is answered.
  const answered = !(incoming && state === CallState.Ringing);
  const remoteVideo = !answered ? undefined : screen ?? (remote && !remote.isVideoMuted() && call.hasRemoteUserMediaVideoTrack ? remote : undefined);
  const localVideo = call.localUsermediaFeed && !call.isLocalVideoMuted() && call.hasLocalUserMediaVideoTrack ? call.localUsermediaFeed : undefined;
  const ringing = !answered;
  const status = ringing ? (video ? "Incoming video call" : "Incoming call") : connectedAt ? <CallTimer since={connectedAt} /> : (state && STATUS[state]) || "Calling…";
  const sound = remote && <Stream key="audio" stream={remote.stream} audioOnly />;
  const muted = call.isMicrophoneMuted();

  if (minimized && !ringing) {
    return (
      <>
        {sound}
        <div className="call-pill" role="region" aria-label="Current call">
          <button type="button" onClick={() => useCall.setState({ minimized: false })}>{avatar}<b>{name}</b><span>{status}</span></button>
          <IconButton icon={muted ? "mic-off" : "mic"} label={muted ? "Unmute" : "Mute"} onClick={() => attempt(() => toggleMic())} />
          <IconButton icon="phone-off" label="End call" className="danger" onClick={endCall} />
        </div>
      </>
    );
  }
  return (
    <div className="call-screen" role="dialog" aria-label={`Call with ${name}`} data-video={!!remoteVideo || undefined}>
      {sound}
      {remoteVideo && <Stream stream={remoteVideo.stream} muted className="call-remote" />}
      {!ringing && <header><IconButton icon="minimize" label="Minimise call" onClick={() => useCall.setState({ minimized: true })} /></header>}
      <div className="call-peer">
        {!remoteVideo && avatar}
        <h2>{name}</h2>
        <p>{status}</p>
        {remote?.isAudioMuted() && connectedAt && <p className="call-note"><Icon name="mic-off" size={14} /> {name}'s microphone is off</p>}
      </div>
      {localVideo && <Stream stream={localVideo.stream} muted className="call-local" />}
      <footer className="call-controls">
        {ringing ? (
          <>
            <CallButton icon="phone-off" label="Decline" danger onClick={endCall} />
            {video && <CallButton icon="phone" label="Audio only" onClick={() => attempt(() => answerCall(false))} />}
            <CallButton icon={video ? "video" : "phone"} label="Accept" accept onClick={() => attempt(() => answerCall(video))} />
          </>
        ) : (
          <>
            <CallButton icon={localVideo ? "video" : "video-off"} label={localVideo ? "Stop video" : "Start video"} on={!!localVideo} onClick={() => attempt(toggleCamera)} />
            {"getDisplayMedia" in (navigator.mediaDevices ?? {}) && <CallButton icon="screen" label={call.isScreensharing() ? "Stop sharing" : "Share screen"} on={call.isScreensharing()} onClick={() => attempt(toggleScreenShare)} />}
            <CallButton icon={muted ? "mic-off" : "mic"} label={muted ? "Unmute" : "Mute"} on={!muted} onClick={() => attempt(() => toggleMic())} />
            <CallButton icon="phone-off" label="End" danger onClick={endCall} />
          </>
        )}
      </footer>
    </div>
  );
}
