import type { MatrixClient } from "matrix-js-sdk";
import { beforeEach, expect, it, vi } from "vitest";

const p = vi.hoisted(() => ({
  allowed: "granted", token: "ab12", arrive: true, answer: { status: 200, body: { rejected: [] as string[] } },
  heard: (_: Record<string, unknown>) => undefined as void, back: () => undefined as void, registered: 0, asked: 0,
}));
vi.mock("@/config", async (real) => ({ ...(await real<object>()), PUSH_GATEWAY_URL: "https://push.example/_matrix/push/v1/notify", PUSH_APP_ID: "app.test" }));
vi.mock("@/platform", async (real) => ({
  ...(await real<object>()),
  platform: "ios",
  notifications: { permission: async () => p.allowed },
  onReturn: (cb: () => void) => ((p.back = cb), () => undefined),
  registerForPush: async (ask: boolean, onToken: (t: string) => void) => {
    if (ask) p.asked++;
    if (p.allowed !== "granted") return () => undefined;
    p.registered++;
    if (p.token) onToken(p.token);
    return () => undefined;
  },
  onPush: async (cb: typeof p.heard) => ((p.heard = cb), () => undefined),
  askGateway: async (_: string, data: { notification: { event_id: string } }) => {
    if (p.answer.status === 200 && p.arrive) setTimeout(() => p.heard({ event_id: data.notification.event_id }), 1);
    return p.answer;
  },
}));

let kept: object[];
let refuse = false;
const client = { getSafeUserId: () => "@me:hs", setPusher: async (x: object) => { if (refuse) throw new Error("No"); kept = [x]; }, getPushers: async () => ({ pushers: kept }) } as unknown as MatrixClient;
let push: typeof import("@/matrix/push");
let settings: typeof import("@/settings");
beforeEach(async () => {
  Object.assign(p, { allowed: "granted", token: "ab12", arrive: true, answer: { status: 200, body: { rejected: [] } }, registered: 0, asked: 0 });
  kept = [];
  refuse = false;
  vi.resetModules();
  push = await import("@/matrix/push");
  settings = await import("@/settings");
  settings.setSettings({ notifyEnabled: true, notificationsAsked: false });
});
const settle = () => new Promise((r) => setTimeout(r, 5));

it("says where a push gets stuck", async () => {
  push.setUpPush(client);
  await settle();
  const ask = async () => { const c = await push.checkPush(client, 20); return `${c.ok} ${c.text}`; };
  expect(await ask()).toMatch(/^true A test/);
  kept = [];
  expect(await ask()).toMatch(/^true Your server had lost/);
  p.arrive = false;
  expect(await ask()).toMatch(/hasn't reached/);
  p.answer = { status: 200, body: { rejected: ["ab12"] } };
  expect(await ask()).toMatch(/Apple refused/);
  p.answer = { status: 502, body: { rejected: [] } };
  expect(await ask()).toMatch(/couldn't pass/);
  p.allowed = "denied";
  expect(await ask()).toMatch(/doesn't let/);
});

it("tries to register again on return after a failure, and stops once it worked", async () => {
  refuse = true;
  push.setUpPush(client);
  await settle();
  expect(kept).toHaveLength(0);
  refuse = false;
  p.back();
  await settle();
  expect(kept).toHaveLength(1);
  p.back();
  await settle();
  expect(p.registered).toBe(2);
});

it("lets iOS ask only when someone turns notifications on", async () => {
  p.allowed = "default";
  push.setUpPush(client);
  await settle();
  // "Not now" above the chats.
  settings.setSettings({ notificationsAsked: true });
  p.back();
  await settle();
  expect([p.asked, kept.length]).toEqual([0, 0]);
  settings.setSettings({ notifyEnabled: false });
  settings.setSettings({ notifyEnabled: true });
  await settle();
  expect(p.asked).toBe(1);
  // Allowed in the Settings app meanwhile.
  p.allowed = "granted";
  p.back();
  await settle();
  expect(kept).toHaveLength(1);
});
