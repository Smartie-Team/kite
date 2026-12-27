import { ReceiptType, type Room } from "matrix-js-sdk";
import { expect, it } from "vitest";
import { ownReceipt } from "@/matrix/strays";

const room = (shown?: number, hidden?: number) => ({
  getReadReceiptForUserId: (_: string, __: boolean, type = ReceiptType.Read) => {
    const ts = type === ReceiptType.Read ? shown : hidden;
    return ts ? { eventId: type, data: { ts } } : null;
  },
}) as unknown as Room;

it("finds what someone has read, whether others may see it or not", () => {
  expect(ownReceipt(room(), "@me:x")).toBeNull();
  expect(ownReceipt(room(1), "@me:x")?.eventId).toBe("m.read");
  expect(ownReceipt(room(undefined, 1), "@me:x")?.eventId).toBe("m.read.private");
  expect(ownReceipt(room(1, 2), "@me:x")?.eventId).toBe("m.read.private");
  expect(ownReceipt(room(3, 2), "@me:x")?.eventId).toBe("m.read");
});
