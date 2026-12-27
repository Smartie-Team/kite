import { MatrixEvent, type Room } from "matrix-js-sdk";
import { expect, test } from "vitest";
import { summarize } from "@/matrix/events";

const room = { getMember: (id: string) => (id === "@ola-k:example.org" ? { rawDisplayName: "Ola" } : null) } as unknown as Room;
const said = (body: string) => summarize(new MatrixEvent({ type: "m.room.message", sender: "@a:b.c", content: { msgtype: "m.text", body } }), room);

test("people are called by their names where a message has their address", () => {
  expect(said("@ola-k:example.org: can you look?")).toBe("Ola: can you look?");
  expect(said("Ask @someone:matrix.example.com.")).toBe("Ask someone.");
  expect(said("Write to me@example.org: today")).toBe("Write to me@example.org: today");
  expect(said("https://matrix.to/#/@ola-k:example.org")).toBe("https://matrix.to/#/@ola-k:example.org");
});
