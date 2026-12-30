import { tr } from "@/i18n";
/**
 * The key file other Matrix clients read and write: message keys encrypted with a passphrase.
 * https://spec.matrix.org/latest/client-server-api/#key-exports
 * Layout: version 1, salt (16), IV (16), PBKDF2 rounds (4), AES-CTR ciphertext, HMAC-SHA-256 (32).
 */
const HEADER = "-----BEGIN MEGOLM SESSION DATA-----";
const FOOTER = "-----END MEGOLM SESSION DATA-----";
const ROUNDS = 500_000;
// A hostile file could otherwise name billions of rounds and freeze the app.
const MAX_ROUNDS = 10_000_000;

async function deriveKeys(passphrase: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<{ aes: CryptoKey; mac: CryptoKey }> {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(passphrase), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-512", salt, iterations }, base, 512);
  return {
    aes: await crypto.subtle.importKey("raw", bits.slice(0, 32), "AES-CTR", false, ["encrypt", "decrypt"]),
    mac: await crypto.subtle.importKey("raw", bits.slice(32), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]),
  };
}

export async function encryptKeyFile(json: string, passphrase: string, rounds = ROUNDS): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(16));
  iv[8]! &= 0x7f; // The spec clears bit 63, which some AES implementations can't count past.
  const { aes, mac } = await deriveKeys(passphrase, salt, rounds);
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CTR", counter: iv, length: 64 }, aes, new TextEncoder().encode(json)));
  const out = new Uint8Array(37 + body.length + 32);
  out[0] = 1;
  out.set(salt, 1);
  out.set(iv, 17);
  new DataView(out.buffer).setUint32(33, rounds);
  out.set(body, 37);
  out.set(new Uint8Array(await crypto.subtle.sign("HMAC", mac, out.slice(0, -32))), out.length - 32);
  let binary = "";
  for (let i = 0; i < out.length; i += 0x8000) binary += String.fromCharCode(...out.subarray(i, i + 0x8000));
  return [HEADER, ...btoa(binary).match(/.{1,96}/g)!, FOOTER, ""].join("\n");
}

export async function decryptKeyFile(text: string, passphrase: string): Promise<string> {
  const start = text.indexOf(HEADER);
  const end = text.indexOf(FOOTER, start);
  const broken = new Error(tr`This isn't a Matrix key file, or it's damaged`);
  if (start < 0 || end < 0) throw broken;
  let data: Uint8Array<ArrayBuffer>;
  try {
    data = Uint8Array.from(atob(text.slice(start + HEADER.length, end).replace(/\s/g, "")), (c) => c.charCodeAt(0));
  } catch {
    throw broken;
  }
  if (data.length < 69 || data[0] !== 1) throw broken;
  const rounds = new DataView(data.buffer).getUint32(33);
  if (rounds < 1 || rounds > MAX_ROUNDS) throw broken;
  const { aes, mac } = await deriveKeys(passphrase, data.slice(1, 17), rounds);
  if (!(await crypto.subtle.verify("HMAC", mac, data.slice(-32), data.slice(0, -32)))) throw new Error(tr`Wrong passphrase, or the file is damaged`);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-CTR", counter: data.slice(17, 33), length: 64 }, aes, data.slice(37, -32)));
}
