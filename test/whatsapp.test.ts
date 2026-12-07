import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { call, fakeDeps, makeAccount, NOW } from "./helpers";
import { verifyAdmin } from "../src/admin";
import { verifyReviewer } from "../src/login";

const SECRET = "wa-app-secret";
beforeEach(() => { env.WHATSAPP_NUMBER = "+1 555 010 0000"; env.WHATSAPP_VERIFY_TOKEN = "verify-me"; env.WHATSAPP_APP_SECRET = SECRET; });
afterEach(() => { for (const k of ["WHATSAPP_NUMBER", "WHATSAPP_VERIFY_TOKEN", "WHATSAPP_APP_SECRET", "WHATSAPP_TOKEN", "WHATSAPP_PHONE_ID"] as const) delete env[k]; });

const hmac = async (body: string, secret = SECRET) => {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return "sha256=" + [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)))].map((b) => b.toString(16).padStart(2, "0")).join("");
};
const payload = (text: string, from = "919876543210", name = "Lal Mawi") => JSON.stringify({ entry: [{ changes: [{ value: { contacts: [{ wa_id: from, profile: { name } }], messages: [{ from, type: "text", text: { body: text } }] } }] }] });
const hook = async (body: string, sig?: string | null, deps = fakeDeps()) =>
  call("/auth/whatsapp/webhook", { method: "POST", body, headers: sig === null ? {} : { "X-Hub-Signature-256": sig ?? (await hmac(body)) } }, deps);
const start = async (extra: Record<string, unknown> = {}, cookie?: string, ip = "1.1.1.1") => {
  const r = await call("/auth/whatsapp/start", { method: "POST", body: JSON.stringify({ next: "/write/", ...extra }), headers: { "CF-Connecting-IP": ip, ...(cookie ? { Cookie: cookie } : {}) }, account: false });
  const d = (await r.json()) as { code?: string; link?: string };
  return { r, d, cookie: (r.headers.get("Set-Cookie") ?? "").split(";")[0] };
};
const status = (cookie?: string, now = NOW) => call("/auth/whatsapp/status", { headers: cookie ? { Cookie: cookie } : {} }, fakeDeps({ now: () => now }));
const writerCookie = (r: Response) => r.headers.getSetCookie().find((c) => c.startsWith("__Host-paite_writer=") && !c.includes("Max-Age=0"));
const send = (code: string, from?: string, name?: string) => hook(payload(`Paite Daily sign-in code: ${code}`, from, name));

describe("WhatsApp sign-in", () => {
  it("providers reflects the secrets", async () => {
    expect(await (await call("/auth/providers")).json()).toMatchObject({ whatsapp: true });
    delete env.WHATSAPP_APP_SECRET;
    expect(await (await call("/auth/providers")).json()).toMatchObject({ whatsapp: false });
  });

  it("start returns a code and link and sets the browser cookie", async () => {
    const s = await start();
    expect(s.d.code).toMatch(/^[A-HJ-KM-NP-Z2-9]{6}$/);
    expect(s.d.link).toBe(`https://wa.me/15550100000?text=${encodeURIComponent("Paite Daily sign-in code: " + s.d.code)}`);
    const c = s.r.headers.get("Set-Cookie")!;
    expect(c).toMatch(/^__Host-paite_wa=[0-9a-f]{64}; Path=\/; Max-Age=600; HttpOnly; Secure; SameSite=Lax$/);
    const row = (await env.DB.prepare("SELECT browser_hash FROM wa_logins WHERE code = ?1").bind(s.d.code).first<{ browser_hash: string }>())!;
    expect(row.browser_hash).not.toContain(s.cookie.split("=")[1]);
  });

  it("start is rate limited per IP and connect needs a signed-in account", async () => {
    for (let i = 0; i < 10; i++) expect((await start({}, undefined, "7.7.7.7")).r.status).toBe(200);
    expect((await start({}, undefined, "7.7.7.7")).r.status).toBe(429);
    expect((await start({ connect: true }, undefined, "7.7.7.8")).r.status).toBe(401);
  });

  it("verify-token handshake", async () => {
    expect(await (await call("/auth/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=12345")).text()).toBe("12345");
    expect((await call("/auth/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=12345")).status).toBe(403);
    expect((await call("/auth/whatsapp/webhook?hub.challenge=12345")).status).toBe(403);
  });

  it("a bad or missing signature is 401 and confirms nothing", async () => {
    const s = await start();
    const body = payload(`code ${s.d.code}`);
    expect((await hook(body, null)).status).toBe(401);
    expect((await hook(body, await hmac(body, "other"))).status).toBe(401);
    expect((await hook(body, "sha256=" + "0".repeat(64))).status).toBe(401);
    expect((await (await status(s.cookie)).json())).toEqual({ state: "waiting" });
  });

  it("a signed message confirms the code once; the same browser gets the account, once", async () => {
    const s = await start({ next: "/write/?x=1" });
    expect((await status(s.cookie)).status).toBe(200);
    expect(await (await status(s.cookie)).json()).toEqual({ state: "waiting" });
    expect((await send(s.d.code!.toLowerCase())).status).toBe(200); // lower case works
    const r = await status(s.cookie);
    expect(await r.json()).toEqual({ state: "done", next: "/write/?x=1" });
    expect(writerCookie(r)).toBeTruthy();
    expect(r.headers.getSetCookie().some((c) => c.startsWith("__Host-paite_wa=;"))).toBe(true);
    // used: a second poll gets nothing, and the code cannot be confirmed again
    expect(await (await status(s.cookie)).json()).toEqual({ state: "expired" });
    await send(s.d.code!);
    const w = await env.DB.prepare("SELECT w.name, w.email FROM account_identities i JOIN writers w ON w.id = i.writer_id WHERE i.provider = 'whatsapp' AND i.subject = '+919876543210'").first<{ name: string; email: string | null }>();
    expect(w).toEqual({ name: "Lal Mawi", email: null });
  });

  it("status refuses without the cookie or with another browser's", async () => {
    const a = await start(), b = await start({}, undefined, "2.2.2.2");
    await send(a.d.code!);
    expect((await status()).status).toBe(403);
    expect(await (await status(b.cookie)).json()).toEqual({ state: "waiting" });
    expect(await (await status("__Host-paite_wa=" + "ab".repeat(32))).json()).toEqual({ state: "expired" });
    expect((await (await status(a.cookie)).json() as { state: string }).state).toBe("done");
  });

  it("a code expires after 10 minutes, for the webhook and for status", async () => {
    const s = await start();
    expect((await (await status(s.cookie, NOW + 9 * 60_000)).json() as { state: string }).state).toBe("waiting");
    expect(await (await status(s.cookie, NOW + 10 * 60_000 + 1)).json()).toEqual({ state: "expired" });
    await env.DB.prepare("UPDATE wa_logins SET expires_at = ?2 WHERE code = ?1").bind(s.d.code, NOW - 1).run();
    await send(s.d.code!);
    expect((await env.DB.prepare("SELECT confirmed_at FROM wa_logins WHERE code = ?1").bind(s.d.code).first<{ confirmed_at: number | null }>())!.confirmed_at).toBeNull();
  });

  it("unknown codes and other text are ignored with 200", async () => {
    expect((await send("ZZZZZZ")).status).toBe(200);
    expect((await hook(payload("hello there"))).status).toBe(200);
    expect((await hook("not json")).status).toBe(200); // signed but unreadable: still 200 for Meta
  });

  it("the same number twice is the same account; the name falls back", async () => {
    const one = await start(), two = await start({}, undefined, "3.3.3.3");
    await send(one.d.code!, "447700900123", "x");
    await send(two.d.code!, "447700900123", "Other Name");
    await status(one.cookie); await status(two.cookie);
    const ids = await env.DB.prepare("SELECT writer_id, COUNT(*) AS n FROM account_identities WHERE subject = '+447700900123'").first<{ writer_id: number; n: number }>();
    expect(ids!.n).toBe(1);
    expect((await env.DB.prepare("SELECT name FROM writers WHERE id = ?1").bind(ids!.writer_id).first<{ name: string }>())!.name).toBe("Paite Daily friend");
  });

  it("connect links the number to the signed-in account and refuses one taken by another", async () => {
    const me = await makeAccount({ email: "me@example.org" }), other = await makeAccount({ email: "o@example.org" });
    const s = await start({ connect: true }, me.cookie, "4.4.4.4");
    await send(s.d.code!, "919000000001");
    const r = await status(s.cookie);
    expect(await r.json()).toMatchObject({ state: "done" });
    expect(writerCookie(r)).toBeUndefined();
    expect((await env.DB.prepare("SELECT writer_id FROM account_identities WHERE provider = 'whatsapp' AND subject = '+919000000001'").first<{ writer_id: number }>())!.writer_id).toBe(me.id);
    const t = await start({ connect: true }, other.cookie, "5.5.5.5");
    await send(t.d.code!, "919000000001");
    const r2 = await status(t.cookie);
    expect(await r2.json()).toEqual({ state: "taken" });
    expect(writerCookie(r2)).toBeUndefined();
  });

  it("a WhatsApp account has no email and is never a reviewer or admin", async () => {
    const s = await start();
    await send(s.d.code!, "919111111111", "Owner");
    const r = await status(s.cookie);
    const cookie = writerCookie(r)!.split(";")[0];
    const rq = new Request("https://paite.lamkalabs.com/", { headers: { Cookie: cookie } });
    expect(await verifyReviewer(rq, env, NOW)).toBeNull();
    expect(await verifyAdmin(rq, env, NOW)).toBeNull();
  });

  it("the optional reply is sent only with WHATSAPP_TOKEN and WHATSAPP_PHONE_ID, and errors are swallowed", async () => {
    const seen: { url: string; body: string }[] = [];
    const f = (async (url: string, init?: RequestInit) => { seen.push({ url: String(url), body: String(init?.body) }); throw new Error("down"); }) as unknown as typeof fetch;
    const a = await start();
    await hook(payload(a.d.code!), undefined, fakeDeps({ fetch: f }));
    expect(seen).toHaveLength(0);
    env.WHATSAPP_TOKEN = "tok"; env.WHATSAPP_PHONE_ID = "123";
    const b = await start({}, undefined, "6.6.6.6");
    expect((await hook(payload(b.d.code!), undefined, fakeDeps({ fetch: f }))).status).toBe(200);
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toBe("https://graph.facebook.com/v19.0/123/messages");
    expect(JSON.parse(seen[0].body)).toMatchObject({ to: "919876543210", type: "text" });
  });
});
