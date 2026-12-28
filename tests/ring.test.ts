import { MatrixEvent } from "matrix-js-sdk";
import { expect, it, vi } from "vitest";
import { answerWhenRinging, ringsUntil, wasTapped } from "@/matrix/ring";

const me = "@me:x";
const now = 1_000_000;
const ring = (content: object = {}, sender = "@ann:x") => new MatrixEvent({
  type: "org.matrix.msc4075.rtc.notification", event_id: "$1", room_id: "!r", sender, origin_server_ts: now,
  content: { "notification_type": "ring", "m.mentions": { user_ids: [], room: true }, "sender_ts": now, "lifetime": 30_000, ...content },
});

it("rings for calls meant for us, including ones without a call slot", () => {
  expect(ringsUntil(ring(), me, now + 1000)).toBe(now + 30_000);
  expect(ringsUntil(ring({ "m.mentions": { user_ids: [me] } }), me, now)).toBe(now + 30_000);
});
it("stays quiet for everything else", () => {
  expect(ringsUntil(ring(), me, now + 30_001)).toBeNull();
  expect(ringsUntil(ring({}, me), me, now)).toBeNull();
  expect(ringsUntil(ring({ "m.mentions": { user_ids: ["@bob:x"] } }), me, now)).toBeNull();
  expect(ringsUntil(ring({ notification_type: "notification" }), me, now)).toBeNull();
  expect(ringsUntil(ring({ lifetime: "long" }), me, now)).toBeNull();
});
it("never rings for more than two minutes, whatever the caller asks", () => {
  expect(ringsUntil(ring({ lifetime: 9e9 }), me, now)).toBe(now + 120_000);
});
it("answers the call that was tapped once, and not a minute later", () => {
  vi.useFakeTimers();
  answerWhenRinging("a");
  expect(wasTapped("b")).toBe(false);
  expect(wasTapped("a")).toBe(true);
  expect(wasTapped("a")).toBe(false);
  answerWhenRinging("a");
  vi.advanceTimersByTime(60_001);
  expect(wasTapped("a")).toBe(false);
  vi.useRealTimers();
});
