// Makes encrypted messages with the library Kite uses, for main.swift to read.
import { initAsync, OlmMachine, UserId, DeviceId, RoomId, EncryptionSettings } from "@matrix-org/matrix-sdk-crypto-wasm";
await initAsync();
const room = new RoomId("!kitchen:example.org");
const m = await OlmMachine.initialize(new UserId("@ida:example.org"), new DeviceId("PHONE"));
const settings = new EncryptionSettings();
settings.rotationPeriodMessages = 100_000n;
await m.shareRoomKey(room, [], settings);
const messages = [];
for (let i = 0; i < 600; i++) {
  const sent = JSON.parse(await m.encryptRoomEvent(room, "m.room.message", JSON.stringify({ msgtype: "m.text", body: `Суп ${i}` })));
  if ([0, 1, 255, 256, 257, 599].includes(i)) messages.push({ body: `Суп ${i}`, ciphertext: sent.ciphertext });
}
const [key] = JSON.parse(await m.exportRoomKeys(() => true));
console.log(JSON.stringify({ key: key.session_key, messages }));
process.exit(0);
