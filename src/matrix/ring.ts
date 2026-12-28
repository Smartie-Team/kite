/**
 * Ringing for LiveKit calls. Element rings this way in direct chats, and so does Kite when the server has LiveKit.
 * The SDK can check these events too, but it drops the ones from Element versions that don't announce a call slot.
 */
import { EventType, MatrixEventEvent, RelationType, RoomEvent, type MatrixClient, type MatrixEvent, type Room } from "matrix-js-sdk";
import { getCallNotificationExpiry, MatrixRTCSessionEvent } from "matrix-js-sdk/lib/matrixrtc";
import { create } from "zustand";
import { isAppFocused, notifications, systemCalls } from "@/platform";
import { startRinging } from "@/sounds";
import { toast } from "@/ui/store";
import { getClient } from "./client";
import { isRing, isVideoRing } from "./events";
import { joinGroupCall, useGroupCall } from "./groupCall";

export interface Ring {
  roomId: string;
  eventId: string;
  sender: string;
  video: boolean;
  /** Names the call on the iPhone's call screen. */
  callId: string;
}
export const useRing = create<{ ring: Ring | null }>(() => ({ ring: null }));

/** Until when this event may ring us, or null when it isn't for us. */
export function ringsUntil(ev: MatrixEvent, me: string, now = Date.now()): number | null {
  const c = ev.getContent();
  if (!isRing(ev) || ev.isRedacted() || ev.getSender() === me) return null;
  if (!Number.isFinite(c.sender_ts) || !Number.isFinite(c.lifetime)) return null;
  const mentions = c["m.mentions"] as { room?: boolean; user_ids?: string[] } | undefined;
  if (mentions?.room !== true && !(Array.isArray(mentions?.user_ids) && mentions.user_ids.includes(me))) return null;
  const until = getCallNotificationExpiry(c as { sender_ts: number; lifetime: number }, ev.getTs(), now);
  return until > now ? until : null;
}

let tapped = { callId: "", until: 0 };
/** Someone tapped the notification of a ringing call. Kite may only be starting, so the call itself can come later. */
export const answerWhenRinging = (callId: string) => void (tapped = { callId, until: Date.now() + 60_000 });
export function wasTapped(callId: string): boolean {
  const yes = tapped.callId === callId && Date.now() < tapped.until;
  if (yes) tapped.callId = "";
  return yes;
}

type EndReason = Parameters<typeof systemCalls.end>[1];
let cleanup: (() => void) | null = null;
/** Stops the ringing. Without a reason the call goes on, so the iPhone's call screen stays. */
function stop(reason?: EndReason): void {
  const { ring } = useRing.getState();
  cleanup?.();
  cleanup = null;
  useRing.setState({ ring: null });
  if (ring && reason && systemCalls.available) void systemCalls.end(ring.callId, reason);
}

const sendDecline = (roomId: string, eventId: string) =>
  getClient().sendEvent(roomId, EventType.RTCDecline, { "m.relates_to": { rel_type: RelationType.Reference, event_id: eventId } });

const declines = (ev: MatrixEvent, eventId: string) => ev.getType() === EventType.RTCDecline && ev.getContent()["m.relates_to"]?.event_id === eventId;
/** Calls back when someone declines the given ring. */
export function onDecline(client: MatrixClient, eventId: string, who: (userId: string) => boolean, run: () => void): () => void {
  const check = (ev: MatrixEvent) => {
    if (declines(ev, eventId) && who(ev.getSender()!)) run();
  };
  client.on(RoomEvent.Timeline, check);
  client.on(MatrixEventEvent.Decrypted, check);
  return () => {
    client.off(RoomEvent.Timeline, check);
    client.off(MatrixEventEvent.Decrypted, check);
  };
}

async function start(client: MatrixClient, room: Room, ev: MatrixEvent, busy: () => boolean): Promise<void> {
  const me = client.getSafeUserId();
  const eventId = ev.getId()!;
  const session = client.matrixRTC.getRoomSession(room);
  await session.initialMembershipCalculated;
  const until = ringsUntil(ev, me);
  const here = (userId: string) => session.memberships.some((m) => m.sender === userId && !m.isExpired());
  const declined = room.getLiveTimeline().getEvents().some((e) => declines(e, eventId) && e.getSender() === me);
  if (!until || here(me) || declined || useGroupCall.getState().roomId === room.roomId) return;
  if (busy() || useRing.getState().ring) return void sendDecline(room.roomId, eventId).catch(() => undefined);

  const sender = ev.getSender()!;
  const video = isVideoRing(ev);
  const callId = `group:${room.roomId}:${eventId}`;
  useRing.setState({ ring: { roomId: room.roomId, eventId, sender, video, callId } });
  let seen = here(sender);
  const onMembers = () => {
    if (here(me)) stop("elsewhere");
    else if (here(sender)) seen = true;
    else if (seen) stop("remote");
  };
  session.on(MatrixRTCSessionEvent.MembershipsChanged, onMembers);
  const offDecline = onDecline(client, eventId, (id) => id === me, () => stop("elsewhere"));
  const expiry = setTimeout(() => stop("unanswered"), until - Date.now());
  // The caller hung up before we even heard about the call.
  const absent = setTimeout(() => !seen && stop("remote"), 10_000);
  let stopSound = () => {};
  cleanup = () => {
    session.off(MatrixRTCSessionEvent.MembershipsChanged, onMembers);
    offDecline();
    clearTimeout(expiry);
    clearTimeout(absent);
    stopSound();
  };
  // iOS rings and shows the call. When it refuses, for example in a Focus mode, Kite stays quiet too.
  if (systemCalls.available) {
    await systemCalls.start({ id: callId, name: room.name, video, incoming: true }).catch(() => undefined);
    if (wasTapped(callId)) await answerRing(video);
    return;
  }
  stopSound = startRinging("incoming");
  if (!isAppFocused()) void notifications.show({ title: room.name, body: video ? "Incoming video call" : "Incoming call", roomId: room.roomId, onClick: () => undefined });
}

export async function answerRing(video: boolean, fromSystem = false): Promise<void> {
  const { ring } = useRing.getState();
  if (!ring) return;
  stop();
  if (systemCalls.available && !fromSystem) void systemCalls.update({ id: ring.callId, answered: true });
  try {
    await joinGroupCall(ring.roomId, video, { callId: ring.callId });
  } catch (e) {
    if (systemCalls.available) void systemCalls.end(ring.callId, "failed");
    throw e;
  }
}
export function declineRing(): void {
  const { ring } = useRing.getState();
  if (!ring) return;
  stop("local");
  void sendDecline(ring.roomId, ring.eventId).catch((e) => console.warn("Couldn't tell the caller", e));
}

export function watchRings(client: MatrixClient, busy: () => boolean): () => void {
  const seen = new Set<string>();
  const consider = (ev: MatrixEvent) => {
    const id = ev.getId();
    const room = client.getRoom(ev.getRoomId());
    if (!id || !room || seen.has(id) || room.getMyMembership() !== "join" || !ringsUntil(ev, client.getSafeUserId())) return;
    seen.add(id);
    void start(client, room, ev, busy).catch((e) => toast(e instanceof Error ? e.message : "The call failed"));
  };
  client.on(RoomEvent.Timeline, consider);
  client.on(MatrixEventEvent.Decrypted, consider);
  return () => {
    client.off(RoomEvent.Timeline, consider);
    client.off(MatrixEventEvent.Decrypted, consider);
    stop("failed");
  };
}
