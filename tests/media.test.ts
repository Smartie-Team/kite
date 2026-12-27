import { webcrypto } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { decryptAttachment, encryptAttachment, safeType } from "@/matrix/media";

beforeAll(() => {
  if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, "crypto", { value: webcrypto });
});
const bytes = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;

describe("attachment encryption", () => {
  it("round-trips and hides the contents", async () => {
    const { data, file } = await encryptAttachment(bytes("private photo"));
    expect(new TextDecoder().decode(data)).not.toContain("private");
    expect(new TextDecoder().decode(await decryptAttachment(data, { ...file, url: "mxc://hs/a" }))).toBe("private photo");
  });
  it("uses a new key every time", async () => {
    const [a, b] = [await encryptAttachment(bytes("x")), await encryptAttachment(bytes("x"))];
    expect(a.file.key.k).not.toBe(b.file.key.k);
  });
  it("rejects a file the server changed", async () => {
    const { data, file } = await encryptAttachment(bytes("private photo"));
    new Uint8Array(data)[0]! ^= 1;
    await expect(decryptAttachment(data, { ...file, url: "mxc://hs/a" })).rejects.toThrow();
  });
});

it("never renders active content types from strangers", () => {
  for (const t of ["text/html", "image/svg+xml", "application/xhtml+xml"]) expect(safeType(t)).toBe("application/octet-stream");
  expect(safeType("image/png")).toBe("image/png");
});
