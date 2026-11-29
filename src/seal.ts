import type { Env } from "./types";

// Encryption of small secrets at rest: AES-GCM-256, the key derived with HKDF-SHA256 from SESSION_SECRET.
// Each use has its own info string, so one use's key never opens another's data.
const enc = new TextEncoder(), dec = new TextDecoder();
const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b as ArrayBuffer)].map((x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (s: string) => new Uint8Array((s.match(/../g) ?? []).map((h) => parseInt(h, 16)));

export async function sealFor(env: Env, info: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", enc.encode(env.SESSION_SECRET), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: enc.encode("paite-daily ai key v1"), info: enc.encode(info) }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
export async function encryptWith(env: Env, info: string, plain: string): Promise<{ cipher: string; iv: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const c = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await sealFor(env, info), enc.encode(plain));
  return { cipher: hex(c), iv: hex(iv) };
}
export async function decryptWith(env: Env, info: string, cipher: string, iv: string): Promise<string> {
  return dec.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unhex(iv) }, await sealFor(env, info), unhex(cipher)));
}
