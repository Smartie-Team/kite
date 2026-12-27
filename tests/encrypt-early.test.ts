import { EventType, type MatrixClient, type MatrixEvent, type Room } from "matrix-js-sdk";
import { expect, it, vi } from "vitest";
import { readyToEncrypt } from "@/matrix/sdkFixes";

const roomWith = (setup: unknown) => ({ currentState: { getStateEvents: (type: string) => (type === EventType.RoomEncryption ? setup : null) } }) as unknown as Room;
const event = {} as MatrixEvent;
const make = () => {
  const known = new Set<Room>();
  const encryptEvent = vi.fn(async (_: MatrixEvent, room: Room) => {
    if (!known.has(room)) throw new Error("Cannot encrypt event in unconfigured room !a:b");
  });
  const onCryptoEvent = vi.fn(async (room: Room) => void known.add(room));
  const backend = { encryptEvent, onCryptoEvent };
  readyToEncrypt({ cryptoBackend: backend } as unknown as MatrixClient);
  return { backend, encryptEvent, onCryptoEvent };
};

it("sets up a chat's encryption when its first message comes before the SDK is ready", async () => {
  const { backend, encryptEvent, onCryptoEvent } = make();
  const room = roomWith({});
  await backend.encryptEvent(event, room);
  await backend.encryptEvent(event, room);
  expect(onCryptoEvent).toHaveBeenCalledTimes(1);
  expect(encryptEvent).toHaveBeenCalledTimes(3);
});
it("never lets a message out where nothing says how to encrypt it", async () => {
  const { backend } = make();
  await expect(backend.encryptEvent(event, roomWith(null))).rejects.toThrow(/unconfigured/);
});
