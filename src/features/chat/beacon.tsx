/** Live location sharing (MSC3672 beacons). */
import { tr } from "@/i18n";
import { BeaconEvent, M_BEACON, type Beacon, type MatrixEvent, type Room } from "matrix-js-sdk";
import { makeBeaconContent, makeBeaconInfoContent } from "matrix-js-sdk/lib/content-helpers";
import { useEffect, useReducer } from "react";
import { create } from "zustand";
import { getClient } from "@/matrix/client";
import { currentPosition, watchPosition, type Position } from "@/platform";
import { toast } from "@/ui/store";
import { attempt } from "@/ui/store";
import { plural } from "@/ui/time";
import { AskedMap, LocationBodyFrom, parseGeo } from "./content";

interface Share {
  roomId: string;
  infoEventId: string;
  expires: number;
  stop: () => void;
}
export const useLiveShares = create<{ shares: Share[] }>(() => ({ shares: [] }));

/** Finding the place can take a while. Whoever presses Stop meanwhile, or starts again, doesn't want this one any more. */
const latest = new Map<string, object>();

export async function startLiveLocation(roomId: string, durationMs: number): Promise<void> {
  const client = getClient();
  const mine = {};
  latest.set(roomId, mine);
  const first = await currentPosition();
  if (latest.get(roomId) !== mine) return;
  const { event_id } = await client.unstable_createLiveBeacon(roomId, makeBeaconInfoContent(durationMs, true, "Live location"));
  const send = (p: Position) =>
    client.sendEvent(roomId, M_BEACON.name as never, makeBeaconContent(`geo:${p.lat},${p.lon};u=${Math.round(p.accuracy)}`, Date.now(), event_id) as never);
  if (!latest.has(roomId)) return void (await client.unstable_setLiveBeacon(roomId, makeBeaconInfoContent(1, false, "Live location")));
  if (latest.get(roomId) !== mine) return;
  await send(first);
  if (latest.get(roomId) !== mine) return;
  let lastSent = Date.now();
  const expires = Date.now() + durationMs;
  const stop = watchPosition(
    (p) => {
      if (Date.now() - lastSent < 5_000 || Date.now() >= expires) return;
      lastSent = Date.now();
      void send(p).catch(() => undefined);
    },
    () => undefined,
  );
  // The new one takes the place of the last, also on the server.
  const { shares } = useLiveShares.getState();
  shares.forEach((s) => s.roomId === roomId && s.stop());
  useLiveShares.setState({ shares: [...shares.filter((s) => s.roomId !== roomId), { roomId, infoEventId: event_id, expires, stop }] });
  setTimeout(() => {
    if (useLiveShares.getState().shares.some((s) => s.infoEventId === event_id)) void stopLiveLocation(roomId).catch(() => undefined);
  }, Math.min(durationMs, 2 ** 31 - 1));
}
export async function stopLiveLocation(roomId: string): Promise<void> {
  latest.delete(roomId);
  useLiveShares.getState().shares.forEach((s) => s.roomId === roomId && s.stop());
  useLiveShares.setState((s) => ({ shares: s.shares.filter((x) => x.roomId !== roomId) }));
  await getClient().unstable_setLiveBeacon(roomId, makeBeaconInfoContent(1, false, "Live location"));
}
export function BeaconBody({ ev, room }: { ev: MatrixEvent; room: Room }) {
  const [, render] = useReducer((n: number) => n + 1, 0);
  const beacon: Beacon | undefined = room.currentState.beacons.get(`${room.roomId}_${ev.getStateKey()}` as never);
  const current = beacon?.beaconInfoId === ev.getId() ? beacon : undefined;
  useEffect(() => {
    if (!current) return;
    current.monitorLiveness();
    current.on(BeaconEvent.LocationUpdate, render);
    current.on(BeaconEvent.LivenessChange, render);
    return () => {
      current.off(BeaconEvent.LocationUpdate, render);
      current.off(BeaconEvent.LivenessChange, render);
    };
  }, [current]);
  const geo = parseGeo(current?.latestLocationState?.uri);
  const live = !!current?.isLive;
  const mine = ev.getSender() === room.myUserId;
  const left = current ? Math.max(1, Math.round(((current.beaconInfo.timestamp ?? 0) + current.beaconInfo.timeout - Date.now()) / 60_000)) : 0;
  return (
    <div className="location" onClick={(e) => e.stopPropagation()}>
      {geo && live ? <AskedMap {...geo} /> : <LocationBodyFrom label={live ? tr`Waiting for a position…` : tr`Live location ended`} />}
      <div className="location-foot"><b>{tr`Live location`}</b><span>{live ? tr`${plural(left, "minute")} left#time` : tr`Ended`}</span>
        {live && mine && <button type="button" className="link" onClick={() => attempt(async () => (await stopLiveLocation(room.roomId), toast(tr`Stopped sharing`)))}>{tr`Stop sharing#place`}</button>}
      </div>
    </div>
  );
}
