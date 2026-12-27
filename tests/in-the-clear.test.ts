import { EventType, type MatrixClient, type MatrixEvent, type Room } from "matrix-js-sdk";
import { expect, it, vi } from "vitest";
import { mustEncrypt, neverInTheClear } from "@/matrix/sdkFixes";

function make(server: () => Promise<object>) {
  let known = false;
  const room = { roomId: "!a:b", hasEncryptionStateEvent: () => known, currentState: { setUnknownStateEvents: (e: unknown[]) => void (known ||= e.length > 0) } } as unknown as Room;
  const getStateEvent = vi.fn(server);
  const client = {
    getStateEvent,
    getCrypto: () => ({ isEncryptionEnabledInRoom: async () => false }),
    roomState: async () => [{ type: "m.room.name" }, { type: "m.room.encryption" }],
    getEventMapper: () => (e: { type: string }) => ({ getType: () => e.type }),
    shouldEncryptEventForRoom: async () => known,
  };
  neverInTheClear(client as unknown as MatrixClient);
  const should = (e: MatrixEvent) => (client.shouldEncryptEventForRoom as (e: MatrixEvent, r: Room) => Promise<boolean>)(e, room);
  return { client: client as unknown as MatrixClient, should, room, getStateEvent };
}
const event = (type: string, o: object = {}) => ({ getType: () => type, isEncrypted: () => false, isRedaction: () => false, ...o }) as unknown as MatrixEvent;
const missing = () => Promise.reject(Object.assign(new Error("Event not found."), { errcode: "M_NOT_FOUND" }));

it("encrypts for a chat the server says is encrypted, though nothing here does", async () => {
  const { should, room } = make(async () => ({ algorithm: "m.megolm.v1.aes-sha2" }));
  expect(await should(event(EventType.RoomMessage))).toBe(true);
  expect(room.hasEncryptionStateEvent()).toBe(true);
});
it("asks once about an open chat, also when two messages go at the same time", async () => {
  const { client, room, getStateEvent } = make(missing);
  expect(await Promise.all([mustEncrypt(client, room), mustEncrypt(client, room)])).toEqual([false, false]);
  expect(await mustEncrypt(client, room)).toBe(false);
  expect(getStateEvent).toHaveBeenCalledTimes(1);
});
it("sends nothing without an answer, and asks again the next time", async () => {
  let online = false;
  const { should } = make(() => (online ? missing() : Promise.reject(new Error("offline"))));
  await expect(should(event(EventType.RoomMessage))).rejects.toThrow("offline");
  online = true;
  expect(await should(event(EventType.RoomMessage))).toBe(false);
});
it("doesn't ask about what is never encrypted", async () => {
  const { should, getStateEvent } = make(missing);
  await should(event(EventType.Reaction));
  await should(event(EventType.RoomRedaction, { isRedaction: () => true }));
  await should(event(EventType.RoomMessageEncrypted, { isEncrypted: () => true }));
  expect(getStateEvent).not.toHaveBeenCalled();
});
