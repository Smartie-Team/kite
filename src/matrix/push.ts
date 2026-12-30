import { tr } from "@/i18n";
import type { MatrixClient } from "matrix-js-sdk";
import { APP_NAME, PUSH_APP_ID, PUSH_GATEWAY_URL } from "@/config";
import { askGateway, notifications, onPush, onReturn, platform, registerForPush } from "@/platform";
import { getSettings, useSettings } from "@/settings";
import { errorText } from "@/ui/store";
import { useCryptoStore } from "./crypto";
import { pushTag } from "./session";

const payload = (client: MatrixClient) => ({ kite_account: pushTag(client.getSafeUserId()), aps: { "mutable-content": 1, "content-available": 1, alert: { title: APP_NAME, body: tr`New message` }, sound: "default" } });
/** Apple and the gateway never see message text. */
const FORMAT = "event_id_only";
let token = "";
let problem = "";

/** Whether a push got through lately. Being registered isn't enough: the gateway may be down or refuse the key. */
export const pushWorks = () => !!PUSH_GATEWAY_URL && Date.now() - Number(localStorage.getItem("kite.pushWorkedAt") ?? 0) < 3 * 86_400_000;

const tellServer = (client: MatrixClient) => client.setPusher({
  kind: "http",
  app_id: PUSH_APP_ID,
  pushkey: token,
  app_display_name: APP_NAME,
  device_display_name: "iPhone",
  lang: navigator.language || "en",
  append: true,
  data: { url: PUSH_GATEWAY_URL, format: FORMAT, default_payload: payload(client) } as never,
});

/** Registers this iPhone with the homeserver through the app's push gateway, and tries again on return if that failed. */
export function setUpPush(client: MatrixClient): () => void {
  if (platform !== "ios" || !PUSH_GATEWAY_URL) return () => undefined;
  let done = false;
  let busy = false;
  let off = () => undefined as void;
  let stopped = false;
  const go = async (ask = false) => {
    if (done || busy || stopped || !getSettings().notifyEnabled) return;
    busy = true;
    try {
      off();
      off = await registerForPush(ask, (t) => {
        token = t;
        if (!stopped) tellServer(client).then(() => ((done = true), (problem = "")), (e) => (problem = errorText(e)));
      }, (message) => (problem = message));
      if (stopped) off();
    } catch (e) {
      problem = errorText(e);
    } finally {
      busy = false;
    }
  };
  // Like Telegram, the iPhone asks right after signing in. The recovery key comes first: that question needs an answer too.
  const calm = () => {
    const { status, making, newRecoveryKey } = useCryptoStore.getState();
    return !making && !newRecoveryKey && status !== "unknown" && status !== "setup";
  };
  const askOnce = async () => {
    if (!calm() || stopped) return;
    offCrypto();
    if ((await notifications.permission()) === "default") await go(true);
  };
  const offCrypto = useCryptoStore.subscribe(() => void askOnce());
  void go().then(askOnce);
  const offSettings = useSettings.subscribe((s, prev) => {
    // The question above the chats was answered.
    if (s.notificationsAsked !== prev.notificationsAsked) void go();
    if (s.notifyEnabled === prev.notifyEnabled) return;
    done = false;
    if (s.notifyEnabled) void go(true);
    else void removePushers(client).catch((e) => console.warn("Could not turn off notifications", e));
  });
  const offReturn = onReturn(() => void go());
  return () => {
    stopped = true;
    offCrypto();
    off();
    offReturn();
    offSettings();
  };
}

export async function removePushers(client: MatrixClient): Promise<void> {
  if (platform !== "ios" || !PUSH_GATEWAY_URL) return;
  const { pushers } = await client.getPushers();
  const deviceId = client.getDeviceId();
  await Promise.all(pushers.filter((p) => p.app_id === PUSH_APP_ID && (!p.device_id || p.device_id === deviceId)).map((p) => client.removePusher(p.pushkey, p.app_id)));
}

export interface PushCheck { ok: boolean; text: string; detail?: string }

/** Follows a push along its whole way and says where it gets stuck. */
export async function checkPush(client: MatrixClient, wait = 15_000): Promise<PushCheck> {
  const bad = (text: string, detail?: string): PushCheck => ({ ok: false, text, detail });
  if (!getSettings().notifyEnabled) return bad(tr`Notifications are turned off above.`);
  if ((await notifications.permission()) !== "granted") return bad(tr`iOS doesn't let Kite show notifications. Allow them in the Settings app, under Kite.`);
  if (!token) return bad(tr`Apple hasn't given this iPhone an address for notifications. Restart Kite and check again.`, problem);
  const mine = async () => (await client.getPushers()).pushers.find((p) => p.app_id === PUSH_APP_ID && p.pushkey === token && (p.data as { url?: string }).url === PUSH_GATEWAY_URL);
  let wasMissing = false;
  try {
    if (!(await mine())) {
      wasMissing = true;
      await tellServer(client);
      if (!(await mine())) return bad(tr`Your server didn't keep this iPhone's registration.`);
    }
  } catch (e) {
    return bad(tr`Your server refused to register this iPhone.`, errorText(e));
  }
  const id = `$kite-test-${crypto.randomUUID()}`; // AppDelegate.swift knows the room below.
  let arrived = () => undefined as void;
  const arrival = new Promise<boolean>((resolve) => (arrived = () => resolve(true)));
  const off = await onPush((data) => data.event_id === id && arrived());
  try {
    const { status, body } = await askGateway(PUSH_GATEWAY_URL, { notification: {
      event_id: id, room_id: "!kite-test", prio: "high", counts: { unread: 1 },
      devices: [{ app_id: PUSH_APP_ID, pushkey: token, data: { format: FORMAT, default_payload: payload(client) } }],
    } });
    if (status !== 200) return bad(tr`The push gateway couldn't pass the notification to Apple.`, `HTTP ${status}`);
    if ((body as { rejected?: string[] } | null)?.rejected?.length) return bad(tr`Apple refused this iPhone's address. The gateway may be set up for the other kind of build, or for another app.`);
    if (!(await Promise.race([arrival, new Promise<false>((r) => setTimeout(() => r(false), wait))]))) return bad(tr`Apple took the notification, but it hasn't reached this iPhone. Check the connection and try again.`);
  } catch (e) {
    return bad(tr`Kite can't reach the push gateway.`, errorText(e));
  } finally {
    off();
  }
  return { ok: true, text: wasMissing ? tr`Your server had lost this iPhone. It's registered again, and a test notification arrived.` : tr`A test notification arrived. Your own messages never notify you, so try with someone else's.` };
}
