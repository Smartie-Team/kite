import { tr } from "@/i18n";
import type { Room } from "matrix-js-sdk";
import { MatrixRTCSessionEvent, type CallMembership } from "matrix-js-sdk/lib/matrixrtc";
import type { Track } from "livekit-client";
import { useEffect, useRef, useState } from "react";
import { getClient, useClient } from "@/matrix/client";
import { memberName } from "@/matrix/events";
import { joinGroupCall, leaveGroupCall, toggleGroupCamera, toggleGroupMic, toggleGroupScreen, useGroupCall, type GroupMember } from "@/matrix/groupCall";
import { useChat, callsNeedOpening, canJoinGroupCall, openCallsToMembers } from "@/matrix/rooms";
import { useCall } from "@/matrix/calls";
import { answerRing, declineRing, useRing } from "@/matrix/ring";
import { confirmDialog } from "@/ui/confirm";
import { Icon } from "@/ui/Icon";
import { Avatar, IconButton, Spinner } from "@/ui/kit";
import { attempt } from "@/ui/store";
import { plural } from "@/ui/time";
import { CallButton, CallTimer } from "./CallScreen";

const usersOf = (list: CallMembership[]) => [...new Set(list.filter((m) => !m.isExpired()).map((m) => m.sender))];

/** User IDs currently in the room's group call. */
export function useGroupCallMembers(room: Room): string[] {
  const client = useClient();
  const [users, setUsers] = useState<string[]>([]);
  useEffect(() => {
    const session = client.matrixRTC.getRoomSession(room);
    const update = () => setUsers((prev) => {
      const next = usersOf(session.memberships);
      return prev.join() === next.join() ? prev : next;
    });
    session.on(MatrixRTCSessionEvent.MembershipsChanged, update);
    void session.initialMembershipCalculated.then(update);
    update();
    return () => void session.off(MatrixRTCSessionEvent.MembershipsChanged, update);
  }, [room]);
  const joined = useGroupCall((s) => s.roomId === room.roomId);
  return joined ? [] : users;
}

export function openGroupCall(roomId: string, video: boolean): void {
  attempt(async () => {
    if (useCall.getState().call) throw new Error(tr`You're already in a call`);
    const room = getClient().getRoom(roomId);
    if (room && !canJoinGroupCall(room)) throw new Error(tr`Only admins can join calls here. An owner can change this under Permissions.`);
    if (room && !useGroupCall.getState().roomId && callsNeedOpening(room)) {
      return confirmDialog({
        title: tr`Let members join calls?`,
        text: tr`Only admins can join calls in this group right now. Members will be able to start and join them.`,
        confirm: tr`Allow and call`,
        onConfirm: async () => {
          await openCallsToMembers(room);
          await joinGroupCall(roomId, video);
        },
      });
    }
    await joinGroupCall(roomId, video);
  });
}

function TrackVideo({ track, mirror, contain }: { track: Track; mirror?: boolean; contain?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current!;
    track.attach(el);
    return () => void track.detach(el);
  }, [track]);
  return <video ref={ref} autoPlay playsInline muted data-mirror={mirror || undefined} data-contain={contain || undefined} />;
}
function TrackAudio({ track }: { track: Track }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const el = ref.current!;
    track.attach(el);
    return () => void track.detach(el);
  }, [track]);
  return <audio ref={ref} autoPlay />;
}

function Tile({ m, room, screen }: { m: GroupMember; room: Room; screen?: boolean }) {
  const name = m.local ? tr`You` : memberName(room, m.userId);
  const track = screen ? m.screen : m.camera;
  return (
    <div className="call-tile" data-local={m.local || undefined} data-speaking={(m.speaking && !screen) || undefined} data-waiting={m.waiting || undefined}>
      {track ? <TrackVideo track={track} mirror={m.local && !screen} contain={screen} /> : <Avatar id={m.userId} name={memberName(room, m.userId)} mxc={room.getMember(m.userId)?.getMxcAvatarUrl()} size={88} />}
      <span className="call-tile-name">{!screen && m.muted && <Icon name="mic-off" size={14} />}{screen ? tr`${name}'s screen` : name}{m.waiting && tr` (connecting)`}</span>
    </div>
  );
}

/** Someone is calling. */
export function RingScreen() {
  const ring = useRing((s) => s.ring);
  const chat = useChat(ring?.roomId);
  if (!ring) return null;
  const room = getClient().getRoom(ring.roomId);
  const name = chat?.name ?? (room ? memberName(room, ring.sender) : tr`Someone`);
  return (
    <div className="call-screen" role="dialog" aria-label={tr`Call from ${name}`}>
      <div className="call-peer"><Avatar id={chat?.peerId ?? ring.roomId} name={name} mxc={chat?.avatarMxc} size={132} /><h2>{name}</h2><p>{ring.video ? tr`Incoming video call` : tr`Incoming call`}</p></div>
      <footer className="call-controls">
        <CallButton icon="phone-off" label={tr`Decline`} danger onClick={declineRing} />
        {ring.video && <CallButton icon="phone" label={tr`Audio only`} onClick={() => attempt(() => answerRing(false))} />}
        <CallButton icon={ring.video ? "video" : "phone"} label={tr`Accept`} accept onClick={() => attempt(() => answerRing(ring.video))} />
      </footer>
    </div>
  );
}

export function GroupCallScreen() {
  const s = useGroupCall();
  const room = s.roomId ? getClient().getRoom(s.roomId) : null;
  const chat = useChat(s.roomId ?? undefined);
  if (!room) return null;
  const audio = s.members.flatMap((m) => m.audio.map((t) => <TrackAudio key={t.sid ?? m.id} track={t} />));
  if (s.minimized) {
    return (
      <>
        {audio}
        <div className="call-pill" role="region" aria-label={tr`Current call`}>
          <button type="button" onClick={() => useGroupCall.setState({ minimized: false })}><Icon name="users" size={18} /><b>{room.name}</b><CallTimer since={s.startedAt} /></button>
          <IconButton icon={s.mic ? "mic" : "mic-off"} label={s.mic ? tr`Mute` : tr`Unmute`} onClick={() => attempt(() => toggleGroupMic())} />
          <IconButton icon="phone-off" label={tr`Leave call`} className="danger" onClick={() => void leaveGroupCall()} />
        </div>
      </>
    );
  }
  const screens = s.members.filter((m) => m.screen);
  const tiles = s.members.length + screens.length;
  const quiet = s.direct && (s.calling || !s.members.some((m) => m.camera || m.screen));
  const progress = s.status === "connecting" ? tr`Connecting…` : s.status === "reconnecting" ? tr`Reconnecting…` : s.calling ? tr`Ringing…` : null;
  return (
    <div className="call-screen group-call" role="dialog" aria-label={s.direct ? tr`Call with ${room.name}` : tr`Group call in ${room.name}`} data-direct={s.direct || undefined}>
      {audio}
      <header>
        <IconButton icon="minimize" label={tr`Minimise call`} onClick={() => useGroupCall.setState({ minimized: true })} />
        <div><h2>{room.name}</h2><p>{progress ?? (s.direct ? tr`Call` : plural(s.members.length, "participant"))}{s.encrypted && s.status === "connected" && <> · <Icon name="lock" size={12} /> {tr`encrypted`}</>}</p></div>
        {!s.calling && <CallTimer since={s.startedAt} />}
      </header>
      {quiet ? <div className="call-peer"><Avatar id={chat?.peerId ?? room.roomId} name={room.name} mxc={chat?.avatarMxc} size={132} /><h2>{room.name}</h2><p>{progress ?? <CallTimer since={s.startedAt} />}</p></div> : <div className="call-grid" data-count={Math.min(tiles, 9)}>
        {s.status === "connecting" && <Spinner />}
        {screens.map((m) => <Tile key={`${m.id}-screen`} m={m} room={room} screen />)}
        {s.members.map((m) => <Tile key={m.id} m={m} room={room} />)}
      </div>}
      <footer className="call-controls">
        <CallButton icon={s.camera ? "video" : "video-off"} label={s.camera ? tr`Stop video` : tr`Start video`} on={s.camera} onClick={() => attempt(toggleGroupCamera)} />
        {"getDisplayMedia" in (navigator.mediaDevices ?? {}) && <CallButton icon="screen" label={s.sharing ? tr`Stop sharing` : tr`Share screen`} on={s.sharing} onClick={() => attempt(toggleGroupScreen)} />}
        <CallButton icon={s.mic ? "mic" : "mic-off"} label={s.mic ? tr`Mute` : tr`Unmute`} on={s.mic} onClick={() => attempt(() => toggleGroupMic())} />
        <CallButton icon="phone-off" label={s.direct ? tr`End` : tr`Leave`} danger onClick={() => void leaveGroupCall()} />
      </footer>
    </div>
  );
}
