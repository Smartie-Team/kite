import { CallEvent, createNewMatrixCall, type MatrixCall, type MatrixClient } from "matrix-js-sdk";
import { CallErrorCode, CallState } from "matrix-js-sdk/lib/webrtc/call";
import { CallEventHandlerEvent } from "matrix-js-sdk/lib/webrtc/callEventHandler";
import { create } from "zustand";
import { playCallEnd, startRinging } from "@/sounds";
import { toast } from "@/ui/store";
import { isAppFocused, notifications, systemCalls, type SystemCallAction } from "@/platform";
import { getClient } from "./client";
import { findTransport, groupCallId, joinGroupCall, leaveGroupCall, toggleGroupMic, useGroupCall } from "./groupCall";
import { answerRing, answerWhenRinging, declineRing, useRing, wasTapped, watchRings } from "./ring";
import { CALL_MEMBER, callsNeedOpening, canJoinGroupCall, openCallsToMembers, useChats } from "./rooms";

interface CallStoreState {
  call: MatrixCall | null;
  state: CallState | null;
  incoming: boolean;
  video: boolean;
  minimized: boolean;
  connectedAt: number | null;
  /** Bumped when streams or mute state change. */
  tick: number;
}
export const useCall = create<CallStoreState>(() => ({
  call: null,
  state: null,
  incoming: false,
  video: false,
  minimized: false,
  connectedAt: null,
  tick: 0,
}));

type EndReason = Parameters<typeof systemCalls.end>[1];
function endReason(call: MatrixCall): EndReason {
  if (call.hangupReason === CallErrorCode.AnsweredElsewhere) return "elsewhere";
  if (call.hangupReason === CallErrorCode.InviteTimeout) return "unanswered";
  return call.hangupReason && call.hangupReason !== CallErrorCode.UserHangup ? "failed" : "remote";
}

let stopRing: (() => void) | null = null;
const ringOff = () => {
  stopRing?.();
  stopRing = null;
};

function adopt(call: MatrixCall, incoming: boolean, video: boolean): void {
  useCall.setState({ call, state: call.state, incoming, video, minimized: false, connectedAt: null });
  const touch = () => useCall.setState((s) => ({ tick: s.tick + 1 }));
  call.on(CallEvent.State, (state) => {
    if (useCall.getState().call !== call) return;
    useCall.setState({ state });
    if (state === CallState.Connected) {
      ringOff();
      if (!useCall.getState().connectedAt) useCall.setState({ connectedAt: Date.now() });
      if (systemCalls.available && !incoming) void systemCalls.update({ id: call.callId, connected: true });
    } else if (state === CallState.Connecting || state === CallState.CreateAnswer) ringOff();
    else if (state === CallState.Ended) finish(call);
  });
  call.on(CallEvent.FeedsChanged, touch);
  call.on(CallEvent.LocalHoldUnhold, touch);
  call.on(CallEvent.Hangup, () => finish(call));
  call.on(CallEvent.Replaced, (next) => adopt(next, false, video));
  call.on(CallEvent.Error, (e) => {
    if (e.code === CallErrorCode.NoUserMedia) toast("Allow microphone and camera access to make calls");
    else toast("The call failed");
    finish(call);
  });
}

function finish(call: MatrixCall, reason: EndReason = endReason(call)): void {
  if (useCall.getState().call !== call) return;
  ringOff();
  if (systemCalls.available) void systemCalls.end(call.callId, reason);
  if (useCall.getState().connectedAt) playCallEnd();
  useCall.setState({ call: null, state: null, connectedAt: null, minimized: false });
}

let listening = false;
/** The user did something on the iPhone's own call screen. */
function handleSystemCall({ id, action }: SystemCallAction): void {
  const { ring } = useRing.getState();
  if (ring?.callId === id) {
    if (action === "answer") void answerRing(ring.video, true).catch((e) => toast(e instanceof Error ? e.message : "The call failed"));
    else if (action === "end") declineRing();
    return;
  }
  if (id.startsWith("group:")) {
    if (id !== groupCallId()) return;
    if (action === "end") void leaveGroupCall();
    else if (action !== "answer" && useGroupCall.getState().mic !== (action === "unmute")) void toggleGroupMic(true);
    return;
  }
  const { call, video } = useCall.getState();
  if (call?.callId !== id) return;
  if (action === "answer") void answerCall(video, true).catch(() => finish(call, "failed"));
  else if (action === "end") endCall();
  else if (call.isMicrophoneMuted() !== (action === "mute")) void toggleMic(true);
}

/** A tap on the notification of a ringing call answers it, now or as soon as Kite knows about the call. */
export function answerFromPush(callId: string): void {
  const { ring } = useRing.getState();
  const { call, video, incoming } = useCall.getState();
  const failed = (e: unknown) => toast(e instanceof Error ? e.message : "The call failed");
  if (ring?.callId === callId) void answerRing(ring.video).catch(failed);
  else if (call?.callId === callId) void (incoming && answerCall(video).catch(failed));
  else answerWhenRinging(callId);
}

export function watchCalls(client: MatrixClient): () => void {
  const onIncoming = (call: MatrixCall) => {
    if (useCall.getState().call || useGroupCall.getState().roomId || useRing.getState().ring) {
      call.reject(); // Busy.
      return;
    }
    const video = call.type === "video";
    adopt(call, true, video);
    const name = client.getRoom(call.roomId)?.name ?? "Someone";
    if (systemCalls.available) {
      // iOS rings and shows the call. When it refuses, for example in a Focus mode, Kite stays quiet too.
      void systemCalls.start({ id: call.callId, name, video, incoming: true }).catch(() => undefined).then(() => wasTapped(call.callId) && answerFromPush(call.callId));
      return;
    }
    stopRing = startRinging("incoming");
    if (!isAppFocused()) {
      void notifications.show({ title: name, body: video ? "Incoming video call" : "Incoming call", roomId: call.roomId, onClick: () => undefined });
    }
  };
  client.on(CallEventHandlerEvent.Incoming, onIncoming);
  const stopRings = watchRings(client, () => !!useCall.getState().call || !!useGroupCall.getState().roomId);
  if (systemCalls.available && !listening) {
    listening = true;
    systemCalls.onAction(handleSystemCall);
  }
  return () => {
    client.off(CallEventHandlerEvent.Incoming, onIncoming);
    stopRings();
    // Another tab took over, or the session is gone. Nothing here could end the call any more.
    endCall();
    void leaveGroupCall();
    ringOff();
  };
}

/**
 * Calls the other person of a direct chat: through LiveKit when the server has it, as Element does,
 * and otherwise straight from device to device.
 */
export async function startCall(roomId: string, video: boolean): Promise<void> {
  const client = getClient();
  const room = client.getRoom(roomId);
  if (useCall.getState().call || (useGroupCall.getState().roomId ?? roomId) !== roomId) throw new Error("You're already in a call");
  if (room && canJoinGroupCall(room) && (await findTransport(client))) {
    const peer = useChats.getState().chats.get(roomId)?.peerId;
    const peerCan = !peer || room.currentState.maySendStateEvent(CALL_MEMBER, peer);
    if (!peerCan && callsNeedOpening(room)) await openCallsToMembers(room);
    if (peerCan || room.currentState.maySendStateEvent(CALL_MEMBER, peer!)) return joinGroupCall(roomId, video, { ring: true });
  }
  return placeCall(roomId, video);
}

async function placeCall(roomId: string, video: boolean): Promise<void> {
  if (useCall.getState().call || useGroupCall.getState().roomId) throw new Error("You're already in a call");
  const call = createNewMatrixCall(getClient(), roomId);
  if (!call) throw new Error("Calls aren't supported here");
  adopt(call, false, video);
  if (systemCalls.available) {
    const name = getClient().getRoom(roomId)?.name ?? "Call";
    void systemCalls.start({ id: call.callId, name, video, incoming: false }).catch(() => undefined);
  }
  stopRing = startRinging("outgoing");
  try {
    await (video ? call.placeVideoCall() : call.placeVoiceCall());
  } catch (e) {
    finish(call);
    throw e;
  }
}
export async function answerCall(video: boolean, fromSystem = false): Promise<void> {
  const { call } = useCall.getState();
  if (call && systemCalls.available && !fromSystem) void systemCalls.update({ id: call.callId, answered: true });
  ringOff();
  useCall.setState({ incoming: false, video });
  await call?.answer(true, video);
}
export function endCall(): void {
  const { call, state } = useCall.getState();
  if (!call) return;
  if (state === CallState.Ringing) call.reject();
  else call.hangup(CallErrorCode.UserHangup, false);
  finish(call, "local");
}
export async function toggleMic(fromSystem = false): Promise<void> {
  const { call } = useCall.getState();
  await call?.setMicrophoneMuted(!call.isMicrophoneMuted());
  if (call && systemCalls.available && !fromSystem) void systemCalls.update({ id: call.callId, muted: call.isMicrophoneMuted() });
  useCall.setState((s) => ({ tick: s.tick + 1 }));
}
export async function toggleCamera(): Promise<void> {
  const { call } = useCall.getState();
  if (!call) return;
  await call.setLocalVideoMuted(!call.isLocalVideoMuted());
  useCall.setState((s) => ({ tick: s.tick + 1, video: !call.isLocalVideoMuted() || s.video }));
}
export async function toggleScreenShare(): Promise<void> {
  const { call } = useCall.getState();
  await call?.setScreensharingEnabled(!call.isScreensharing());
  useCall.setState((s) => ({ tick: s.tick + 1 }));
}
