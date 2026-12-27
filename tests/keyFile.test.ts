import { describe, expect, it } from "vitest";
import { decryptKeyFile, encryptKeyFile } from "@/matrix/keyFile";

// Test vector used by Element's key export tests.
const VECTOR = `-----BEGIN MEGOLM SESSION DATA-----
AXNhbHRzYWx0c2FsdHNhbHSIiIiIiIiIiIiIiIiIiIiIAAAACmIRUW2OjZ3L2l6j9h0lHlV3M2dx
cissyYBxjsfsAndErh065A8=
-----END MEGOLM SESSION DATA-----`;

describe("key files", () => {
  it("reads a file made by another client", async () => expect(await decryptKeyFile(VECTOR, "password")).toBe("plain"));
  it("rejects a wrong passphrase and other files", async () => {
    await expect(decryptKeyFile(VECTOR, "nope")).rejects.toThrow(/Wrong passphrase/);
    await expect(decryptKeyFile("hello", "x")).rejects.toThrow(/key file/);
  });
  it("round-trips large, non-ASCII content", async () => {
    const json = JSON.stringify(Array.from({ length: 4000 }, (_, i) => ({ i, name: "Žofia 🪁" })));
    expect(await decryptKeyFile(await encryptKeyFile(json, "páss", 1000), "páss")).toBe(json);
  });
});
