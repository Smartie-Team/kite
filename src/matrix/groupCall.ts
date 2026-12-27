/**
 * Group calls: MatrixRTC for who is in the call and for media keys, LiveKit for the media itself.
 * Each participant publishes to their own server's SFU, so we may be connected to several at once.
 */
import { mustEncrypt } from "./sdkFixes";
import type { MatrixClient, Room } from "matrix-js-sdk";
import {
  MatrixRTCSessionEvent,
  selectLivekitTransport,
  type CallMembership,
  type MatrixRTCSession,
  type Transport,
  type UnstableLivekitTransport,
} from "matrix-js-sdk/lib/matrixrtc";
import type { BaseKeyProvider, LocalParticipant, Participant, RemoteParticipant, Room as SfuRoom, Track } from "livekit-client";
import { create } from "zustand";
import { playCallEnd, startRinging } from "@/sounds";
import { systemCalls } from "@/platform";
import { toast } from "@/ui/store";
import { getClient } from "./client";
import { onDecline } from "./ring";

export interface GroupMember {
  id: string;
  userId: string;
  local: boolean;
  speaking: boolean;
  muted: boolean;
  camera: Track | null;
  screen: Track | null;
  audio: Track[];
  /** In the call according to Matrix, but no media connection yet. */
  waiting: boolean;
}
interface GroupCallState {
  roomId: string | null;
  status: "idle" | "connecting" | "connected" | "reconnecting";
  members: GroupMember[];
  mic: boolean;
  camera: boolean;
  sharing: boolean;
  minimized: boolean;
  encrypted: boolean;
  startedAt: number;
  /** Names the call on the iPhone's call screen. */
  callId: string | null;
  /** A call between two people. It ends when the other one leaves. */
  direct: boolean;
  /** Waiting for the other person to answer. */
  calling: boolean;
}
const IDLE: GroupCallState = { roomId: null, status: "idle", members: [], mic: true, camera: false, sharing: false, minimized: false, encrypted: false, startedAt: 0, callId: null, direct: false, calling: false };
export const useGroupCall = create<GroupCallState>(() => IDLE);

export const groupCallId = () => useGroupCall.getState().callId;

type LiveKit = typeof import("livekit-client");
interface Active {
  room: Room;
  session: MatrixRTCSession;
  lk: LiveKit;
  own: SfuRoom;
  stopCalling?: () => void;
  connections: Map<string, Promise<SfuRoom>>;
  keys: BaseKeyProvider | null;
  worker: Worker | null;
  ownTransport: UnstableLivekitTransport;
  off: (() => void)[];
  /** What the user asked for. It can be ahead of the media: they may mute before the call has connected. */
  want: { mic: boolean; camera: boolean };
  /** Device changes under way. Until they finish, the buttons show what was asked for. */
  pending: number;
}
let active: Active | null = null;

export async function findTransport(client: MatrixClient): Promise<UnstableLivekitTransport | null> {
  const fromServer = await client.getRTCTransports().catch(() => [] as Transport[]);
  const wellKnown = (client.getClientWellKnown() as Record<string, unknown> | undefined)?.["org.matrix.msc4143.rtc_foci"];
  return selectLivekitTransport([...fromServer, ...(Array.isArray(wellKnown) ? (wellKnown as Transport[]) : [])]) ?? null;
}

const transportKey = (t: UnstableLivekitTransport) => ("livekit_service_url" in t ? t.livekit_service_url : `${t.url}|${t.server_name ?? ""}`);

/** Gets the SFU address and an access token, from the token service or from our own homeserver. */
async function authorise(client: MatrixClient, session: MatrixRTCSession, t: UnstableLivekitTransport, memberId: string): Promise<{ url: string; jwt: string }> {
  if ("livekit_service_url" in t) {
    const res = await fetch(`${t.livekit_service_url.replace(/\/$/, "")}/sfu/get`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ room: session.room.roomId, openid_token: await client.getOpenIdToken(), device_id: client.getDeviceId() }),
    });
    if (!res.ok) throw new Error("The call server refused the connection");
    return (await res.json()) as { url: string; jwt: string };
  }
  const { jwt } = await client.getLivekitToken({ url: t.url, server_name: t.server_name, room_id: session.room.roomId, slot_id: session.slotId, member_id: memberId });
  return { url: t.url, jwt };
}

const RING_FOR = 60_000;
/** `ring` calls the other person of a direct chat. `callId` belongs to a ringing call that is being answered. */
export async function joinGroupCall(roomId: string, video: boolean, opts: { ring?: boolean; callId?: string } = {}): Promise<void> {
  if (active || useGroupCall.getState().roomId) {
    if (useGroupCall.getState().roomId === roomId) return useGroupCall.setState({ minimized: false });
    throw new Error("You're already in a call");
  }
  const client = getClient();
  const room = client.getRoom(roomId);
  if (!room) throw new Error("This chat isn't available");
  const callId = opts.callId ?? `group:${roomId}:${Date.now()}`;
  const direct = !!opts.ring || !!opts.callId;
  useGroupCall.setState({ ...IDLE, roomId, status: "connecting", camera: video, encrypted: room.hasEncryptionStateEvent(), startedAt: Date.now(), callId, direct, calling: !!opts.ring });
  // From here on the call can be ended and muted, also from the iPhone's call screen, while the server still answers.
  let transport: Awaited<ReturnType<typeof findTransport>>;
  try {
    transport = await findTransport(client);
    if (!transport) throw new Error("Your homeserver doesn't offer group calls");
  } catch (e) {
    if (groupCallId() === callId) useGroupCall.setState(IDLE);
    throw e;
  }
  if (groupCallId() !== callId) return; // Left meanwhile.
  if (systemCalls.available && !opts.callId) void systemCalls.start({ id: groupCallId()!, name: room.name, video, incoming: false }).catch(() => undefined);
  try {
    const lk = await import("livekit-client");
    const session = client.matrixRTC.getRoomSession(room);
    await session.initialMembershipCalculated;
    const encrypted = await mustEncrypt(client, room);
    const { provider, worker } = encrypted ? await createKeyProvider(lk) : { provider: null, worker: null };
    const now = useGroupCall.getState();
    if (now.callId !== callId) return void worker?.terminate(); // Left while loading.
    const userId = client.getSafeUserId();
    const deviceId = client.getDeviceId()!;
    const memberId = `${userId}:${deviceId}`;

    const a: Active = { room, session, lk, own: null as never, connections: new Map(), keys: provider, worker, ownTransport: transport, off: [], want: { mic: now.mic, camera: now.camera }, pending: 0 };
    active = a;
    if (provider) {
      const onKey = (key: Uint8Array<ArrayBuffer>, index: number, _m: unknown, identity: string) => {
        void lk.createKeyMaterialFromBuffer(key.buffer.slice(key.byteOffset, key.byteOffset + key.byteLength)).then((material) =>
          (provider as unknown as { onSetEncryptionKey(k: CryptoKey, id: string, i: number): void }).onSetEncryptionKey(material, identity, index),
        );
      };
      session.on(MatrixRTCSessionEvent.EncryptionKeyChanged, onKey);
      a.off.push(() => session.off(MatrixRTCSessionEvent.EncryptionKeyChanged, onKey));
    }
    a.own = await connect(a, transport, memberId);
    if (active !== a) return void a.own.disconnect(); // Left while connecting.

    const others = () => session.memberships.some((m) => m.sender !== userId && !m.isExpired());
    const first = session.memberships.length === 0;
    const ringing = !!opts.ring && !others();
    if (ringing) waitForAnswer(a, client);
    session.join({ userId, deviceId, memberId }, [transport], {
      manageMediaKeys: encrypted,
      callIntent: video ? "m.video" : "m.audio",
      // Only whoever starts the call notifies the group.
      notificationType: ringing ? "ring" : first && !direct ? "notification" : undefined,
      notificationLifetimeMs: ringing ? RING_FOR : undefined,
    });
    session.reemitEncryptionKeys();
    let company = others();
    const answered = () => {
      company = true;
      if (!useGroupCall.getState().calling) return;
      a.stopCalling?.();
      useGroupCall.setState({ calling: false, startedAt: Date.now() });
      if (systemCalls.available) void systemCalls.update({ id: callId, connected: true });
    };
    if (company) answered();
    const onMembers = () => {
      if (others()) answered();
      else if (direct && company) return void leaveGroupCall("remote");
      void followOthers(a, memberId);
      publishState();
    };
    session.on(MatrixRTCSessionEvent.MembershipsChanged, onMembers);
    const onFatal = (e: unknown) => {
      console.error("Lost the call session", e);
      toast("You were disconnected from the call");
      void leaveGroupCall();
    };
    session.on(MatrixRTCSessionEvent.MembershipManagerError, onFatal);
    a.off.push(() => session.off(MatrixRTCSessionEvent.MembershipsChanged, onMembers), () => session.off(MatrixRTCSessionEvent.MembershipManagerError, onFatal));
    await followOthers(a, memberId);

    useGroupCall.setState({ status: "connected" });
    if (systemCalls.available && !direct) void systemCalls.update({ id: callId, connected: true });
    await applyDevice(a, "mic");
    await applyDevice(a, "camera");
  } catch (e) {
    await leaveGroupCall();
    throw e;
  }
}

/** Rings until the other person joins, declines or doesn't answer. */
function waitForAnswer(a: Active, client: MatrixClient): void {
  const stopSound = startRinging("outgoing");
  let offDecline = () => {};
  const giveUp = (why: string, reason: "remote" | "unanswered") => {
    toast(why);
    void leaveGroupCall(reason);
  };
  const timer = setTimeout(() => giveUp("No answer", "unanswered"), RING_FOR);
  const onSent = ({ event_id }: { event_id: string }) => {
    offDecline = onDecline(client, event_id, (id) => id !== client.getUserId(), () => giveUp("They declined the call", "remote"));
  };
  a.session.once(MatrixRTCSessionEvent.DidSendCallNotification, onSent);
  a.stopCalling = () => {
    stopSound();
    offDecline();
    clearTimeout(timer);
    a.session.off(MatrixRTCSessionEvent.DidSendCallNotification, onSent);
  };
  a.off.push(a.stopCalling);
}

/** Brings a device in line with what the user wants, including changes they make while it is starting. */
async function applyDevice(a: Active, kind: "mic" | "camera"): Promise<void> {
  const me = a.own?.localParticipant;
  if (!me) return publishState(); // Still connecting. joinGroupCall applies it once connected.
  a.pending++;
  publishState();
  try {
    for (let done: boolean | null = null; done !== a.want[kind] && active === a; ) {
      done = a.want[kind];
      if (kind === "mic" ? me.isMicrophoneEnabled !== done : me.isCameraEnabled !== done) await (kind === "mic" ? me.setMicrophoneEnabled(done) : me.setCameraEnabled(done));
    }
  } catch {
    a.want[kind] = false;
    toast(kind === "mic" ? "Allow microphone access so others can hear you" : "Couldn't start the camera");
  } finally {
    a.pending--;
    publishState();
  }
}

async function createKeyProvider(lk: LiveKit): Promise<{ provider: BaseKeyProvider; worker: Worker }> {
  const { default: E2EEWorker } = await import("livekit-client/e2ee-worker?worker");
  class MatrixKeyProvider extends lk.BaseKeyProvider {
    constructor() {
      super({ ratchetWindowSize: 10, keyringSize: 256 });
    }
  }
  return { provider: new MatrixKeyProvider(), worker: new E2EEWorker() };
}

function connect(a: Active, t: UnstableLivekitTransport, memberId: string): Promise<SfuRoom> {
  const key = transportKey(t);
  const existing = a.connections.get(key);
  if (existing) return existing;
  const { Room: LkRoom, RoomEvent } = a.lk;
  const promise = (async () => {
    const { url, jwt } = await authorise(getClient(), a.session, t, memberId);
    const sfu = new LkRoom({
      adaptiveStream: true,
      dynacast: true,
      publishDefaults: { simulcast: true, dtx: true, red: false },
      ...(a.keys && a.worker ? { encryption: { keyProvider: a.keys, worker: a.worker } } : {}),
    });
    for (const event of [
      RoomEvent.ParticipantConnected, RoomEvent.ParticipantDisconnected, RoomEvent.TrackSubscribed, RoomEvent.TrackUnsubscribed, RoomEvent.TrackMuted,
      RoomEvent.TrackUnmuted, RoomEvent.LocalTrackPublished, RoomEvent.LocalTrackUnpublished, RoomEvent.ActiveSpeakersChanged,
    ]) sfu.on(event, publishState);
    sfu.on(RoomEvent.Reconnecting, () => useGroupCall.setState({ status: "reconnecting" }));
    sfu.on(RoomEvent.Reconnected, () => useGroupCall.setState({ status: "connected" }));
    sfu.on(RoomEvent.Disconnected, () => {
      if (active === a && a.own === sfu) {
        toast("The call was disconnected");
        void leaveGroupCall();
      }
    });
    if (a.keys) await sfu.setE2EEEnabled(true);
    await sfu.connect(url, jwt);
    return sfu;
  })();
  a.connections.set(key, promise);
  promise.catch(() => a.connections.delete(key));
  return promise;
}

/** Connects to the SFUs other members publish on, and drops the ones nobody uses any more. */
async function followOthers(a: Active, memberId: string): Promise<void> {
  const wanted = new Set([transportKey(a.ownTransport)]);
  for (const m of a.session.memberships) {
    const t = selectLivekitTransport(m.transports);
    if (!t) continue;
    wanted.add(transportKey(t));
    void connect(a, t, memberId).then(publishState, (e) => console.warn("Couldn't reach a participant's call server", e));
  }
  for (const [key, conn] of a.connections) {
    if (wanted.has(key)) continue;
    a.connections.delete(key);
    void conn.then((r) => r.disconnect(), () => undefined);
  }
}

const resolved = new WeakMap<Promise<SfuRoom>, SfuRoom>();
function publishState(): void {
  const a = active;
  if (!a) return;
  const { Track: T } = a.lk;
  const client = getClient();
  const byIdentity = new Map<string, CallMembership>();
  for (const m of a.session.memberships) for (const id of [...m.backendIdentities, m.rtcBackendIdentity]) byIdentity.set(id, m);
  const members = new Map<string, GroupMember>();
  const add = (p: Participant, local: boolean) => {
    const membership = byIdentity.get(p.identity);
    // Someone on the SFU who isn't in the Matrix session has no business being heard.
    if (!local && !membership) return;
    const userId = local ? client.getSafeUserId() : membership!.sender;
    const live = (source: Track.Source) => {
      const pub = p.getTrackPublication(source);
      return pub && !pub.isMuted ? (pub.track ?? null) : null;
    };
    members.set(p.identity, {
      id: p.identity,
      userId,
      local,
      speaking: p.isSpeaking,
      muted: !p.isMicrophoneEnabled,
      camera: live(T.Source.Camera),
      screen: live(T.Source.ScreenShare),
      audio: local ? [] : [live(T.Source.Microphone), live(T.Source.ScreenShareAudio)].filter((t): t is Track => !!t),
      waiting: false,
    });
  };
  if (a.own) add(a.own.localParticipant as LocalParticipant, true);
  for (const conn of a.connections.values()) {
    const sfu = resolved.get(conn);
    if (!sfu) void conn.then((r) => !resolved.has(conn) && (resolved.set(conn, r), publishState()), () => undefined);
    else sfu.remoteParticipants.forEach((p: RemoteParticipant) => add(p, false));
  }
  const mine = `${client.getUserId()}:${client.getDeviceId()}`;
  for (const m of a.session.memberships) {
    const ids = [...m.backendIdentities, m.rtcBackendIdentity];
    if (ids.some((id) => members.has(id)) || `${m.sender}:${m.deviceId}` === mine) continue;
    members.set(m.memberId, { id: m.memberId, userId: m.sender, local: false, speaking: false, muted: true, camera: null, screen: null, audio: [], waiting: true });
  }
  const me = a.own?.localParticipant;
  useGroupCall.setState({
    members: [...members.values()],
    mic: me && !a.pending ? me.isMicrophoneEnabled : a.want.mic,
    camera: me && !a.pending ? me.isCameraEnabled : a.want.camera,
    sharing: me?.isScreenShareEnabled ?? false,
  });
}

export async function leaveGroupCall(reason: Parameters<typeof systemCalls.end>[1] = "local"): Promise<void> {
  const a = active;
  active = null;
  const wasConnected = useGroupCall.getState().status !== "connecting";
  const id = groupCallId();
  if (systemCalls.available && id) void systemCalls.end(id, reason);
  useGroupCall.setState(IDLE);
  if (!a) return;
  if (wasConnected) playCallEnd();
  a.off.forEach((f) => f());
  for (const conn of a.connections.values()) void conn.then((r) => r.disconnect(), () => undefined);
  a.worker?.terminate();
  await a.session.leave(5_000).catch(() => undefined);
}

const own = () => active?.own?.localParticipant;
async function toggleDevice(kind: "mic" | "camera"): Promise<void> {
  const a = active;
  if (!a) return useGroupCall.setState((s) => ({ [kind]: !s[kind] })); // Still loading. joinGroupCall reads these.
  a.want[kind] = !useGroupCall.getState()[kind];
  await applyDevice(a, kind);
}
export async function toggleGroupMic(fromSystem = false): Promise<void> {
  await toggleDevice("mic");
  const id = groupCallId();
  if (systemCalls.available && id && !fromSystem) void systemCalls.update({ id, muted: !useGroupCall.getState().mic });
}
export const toggleGroupCamera = () => toggleDevice("camera");
export const toggleGroupScreen = async () => void (await own()?.setScreenShareEnabled(!own()!.isScreenShareEnabled, { audio: true }), publishState());
