import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/index";
import { addSentences, call, fakeDeps, NOW } from "./helpers";
import { verifyWriter } from "../src/writer";
import { decryptWith, encryptWith } from "../src/seal";
import { encryptSecret } from "../src/ai";
import { reviewerName } from "../src/access";
import { addSource } from "../src/kb";
import nextJs from "../public/write/next.js?raw";

const saved = { a: env.ALERT_EMAIL };
afterEach(() => { env.ALERT_EMAIL = saved.a; vi.restoreAllMocks(); clock = NOW; });
const REV = "rev@example.org";
const PW = "correct horse battery";
let clock = NOW;
const deps = (o = {}) => fakeDeps({ now: () => clock, verifyReviewer: async () => REV, ...o });
const mails: { to: string; subject: string; text: string }[] = [];
const bind = () => { mails.length = 0; env.ALERT_EMAIL = { send: async (m: { to: string; subject: string; text: string }) => { mails.push(m); return {}; } } as unknown as SendEmail; };
const post = (path: string, body: unknown, o: { cookie?: string; ip?: string; origin?: string; d?: ReturnType<typeof deps> } = {}) =>
  call(path, { method: "POST", headers: { "CF-Connecting-IP": o.ip ?? "1.1.1.1", ...(o.cookie ? { Cookie: o.cookie } : {}), ...(o.origin ? { Origin: o.origin } : {}) }, body: JSON.stringify(body) }, o.d ?? deps());
const get = (path: string, cookie?: string) => call(path, cookie ? { headers: { Cookie: cookie } } : {}, deps());
const ck = (r: Response) => (r.headers.get("Set-Cookie") ?? "").split(";")[0];
const tokenOf = (m: { text: string }, k: string) => m.text.match(new RegExp(`#${k}=([0-9a-f]{64})`))![1];

async function signup(email = "ada@example.org", name = "Ada Writer", ip = "1.1.1.1") {
  const r = await post("/write/api/signup", { email, name, password: PW, turnstileToken: "t" }, { ip });
  return { r, cookie: ck(r) };
}
async function verified(email = "ada@example.org", name = "Ada Writer") {
  const { cookie } = await signup(email, name);
  await post("/write/api/verify", { token: tokenOf(mails.filter((m) => m.to === email).at(-1)!, "verify") });
  return cookie;
}
const save = async (cookie: string, o: Record<string, unknown> = {}) =>
  (await (await post("/write/api/piece/save", { kind: "poem", title: "My *Song*", body: "line one\nline two", lang: "pck", ...o }, { cookie })).json<{ id: number }>()).id;
async function publish(cookie: string, o: Record<string, unknown> = {}) {
  const id = await save(cookie, o);
  expect((await post("/write/api/piece/submit", { id, agree: true }, { cookie })).status).toBe(200);
  expect((await post("/review/api/writings/decide", { id, decision: "approve" })).status).toBe(200);
  return id;
}

describe("contact details", () => {
  it("are hidden on the public page, kept in the stored body", async () => {
    bind();
    const id = await publish(await verified(), { body: "ring 9876543210 or mail a.b@gmail.com" });
    const html = await (await get(`/writings/my-song-${id}`)).text();
    expect(html).toContain("ring [number hidden] or mail [email hidden]");
    expect(html).not.toContain("9876543210");
    expect((await env.DB.prepare("SELECT body FROM writings WHERE id = ?1").bind(id).first<{ body: string }>())!.body).toContain("9876543210");
  });
});

describe("encryption", () => {
  it("round-trips per info string, and the AI key keeps its format", async () => {
    const s = await encryptWith(env, "writing_comments.phone", "+911234567890");
    expect(await decryptWith(env, "writing_comments.phone", s.cipher, s.iv)).toBe("+911234567890");
    await expect(decryptWith(env, "other", s.cipher, s.iv)).rejects.toThrow();
    const a = await encryptSecret(env, "sk-1");
    expect(await decryptWith(env, "ai_settings.key", a.cipher, a.iv)).toBe("sk-1");
  });
});

describe("accounts", () => {
  it("signs up, sends a verify email, signs in; duplicates look the same but get a different email", async () => {
    bind();
    const a = await signup();
    expect(a.r.status).toBe(200);
    expect(a.r.headers.get("Set-Cookie")).toMatch(/^__Host-paite_writer=[0-9a-f]{64}; Path=\/; Max-Age=2592000; HttpOnly; Secure; SameSite=Strict$/);
    expect(mails[0].subject).toMatch(/confirm/);
    const me = await (await get("/write/api/me", a.cookie)).json<{ writer: { slug: string; verified: boolean } }>();
    expect(me.writer).toMatchObject({ slug: "ada-writer", verified: false });
    const dup = await signup();
    expect(dup.r.status).toBe(200);
    expect(await dup.r.json()).toEqual({ ok: true });
    expect(dup.r.headers.get("Set-Cookie")).toBeNull();
    expect(mails[1].subject).toMatch(/already have/);
    expect((await signup("bob@example.org", "Ada Writer")).r.status).toBe(200);
    expect((await env.DB.prepare("SELECT slug FROM writers WHERE email = 'bob@example.org'").first<{ slug: string }>())!.slug).not.toBe("ada-writer");
  });
  it("needs Turnstile, a valid email, a long enough password and a same-site origin", async () => {
    expect((await post("/write/api/signup", { email: "a@b.co", name: "Ann", password: PW, turnstileToken: "t" }, { d: deps({ verifyTurnstile: async () => false }) })).status).toBe(403);
    expect((await post("/write/api/signup", { email: "nope", name: "Ann", password: PW, turnstileToken: "t" })).status).toBe(400);
    expect((await post("/write/api/signup", { email: "a@b.co", name: "Ann", password: "short", turnstileToken: "t" })).status).toBe(400);
    expect((await post("/write/api/signup", { email: "a@b.co", name: "Ann", password: PW, turnstileToken: "t" }, { origin: "https://evil.example" })).status).toBe(403);
  });
  it("limits sign-ups to 5 an hour per address", async () => {
    for (let i = 0; i < 5; i++) expect((await signup(`u${i}@x.org`, `User ${i}`, "9.9.9.9")).r.status).toBe(200);
    const r = await signup("u9@x.org", "User 9", "9.9.9.9");
    expect(r.r.status).toBe(429);
    expect((await r.r.json<{ error: string }>()).error).toBe("rate_limited");
  });
  it("logs in and out; one answer for wrong password and unknown email; blocked cannot sign in", async () => {
    await signup();
    const bad = await post("/write/api/login", { email: "ada@example.org", password: "wrong password" });
    const unk = await post("/write/api/login", { email: "who@example.org", password: PW });
    expect(bad.status).toBe(401); expect(unk.status).toBe(401);
    expect((await bad.json<{ error: string }>()).error).toBe("bad_login");
    const ok = await post("/write/api/login", { email: " Ada@Example.org ", password: PW });
    expect(ok.status).toBe(200);
    const c = ck(ok);
    expect((await get("/write/api/me", c)).status).toBe(200);
    await post("/write/api/logout", {}, { cookie: c });
    expect((await get("/write/api/me", c)).status).toBe(401);
    const id = (await env.DB.prepare("SELECT id FROM writers").first<{ id: number }>())!.id;
    expect((await post("/review/api/writings/block", { writerId: id, blocked: true })).status).toBe(200);
    const blocked = await post("/write/api/login", { email: "ada@example.org", password: PW });
    expect((await blocked.json<{ error: string }>()).error).toBe("blocked");
  });
  it("rate-limits failed logins", async () => {
    await signup();
    for (let i = 0; i < 10; i++) await post("/write/api/login", { email: "ada@example.org", password: "wrong password" });
    expect((await post("/write/api/login", { email: "ada@example.org", password: PW })).status).toBe(429);
  });
  it("verify link works once; reset link sets a password once, expires, and signs out others", async () => {
    bind();
    const a = await signup();
    const t = tokenOf(mails[0], "verify");
    expect((await post("/write/api/verify", { token: t })).status).toBe(200);
    expect((await post("/write/api/verify", { token: t })).status).toBe(400);
    expect((await (await get("/write/api/me", a.cookie)).json<{ writer: { verified: boolean } }>()).writer.verified).toBe(true);
    expect((await post("/write/api/link", { email: "ada@example.org", purpose: "reset" })).status).toBe(200);
    expect((await post("/write/api/link", { email: "nobody@example.org", purpose: "reset" })).status).toBe(200);
    expect(mails.filter((m) => /new password/.test(m.subject))).toHaveLength(1);
    const rt = tokenOf(mails.at(-1)!, "reset");
    const r = await post("/write/api/password", { token: rt, password: "another good one" });
    expect(r.status).toBe(200);
    expect((await get("/write/api/me", a.cookie)).status).toBe(401);
    expect((await get("/write/api/me", ck(r))).status).toBe(200);
    expect((await post("/write/api/password", { token: rt, password: "another good one" })).status).toBe(400);
    expect((await post("/write/api/login", { email: "ada@example.org", password: "another good one" })).status).toBe(200);
    await post("/write/api/link", { email: "ada@example.org", purpose: "reset" }, { ip: "2.2.2.2" });
    const t2 = tokenOf(mails.at(-1)!, "reset");
    clock += 61 * 60_000;
    expect((await post("/write/api/password", { token: t2, password: "yet another one" })).status).toBe(400);
    expect(await verifyWriter(new Request("https://x/", { headers: { Cookie: a.cookie } }), env, NOW)).toBeNull();
  });
  it("expires a verify link after 24 hours", async () => {
    bind();
    await signup();
    clock += 25 * 3_600_000;
    expect((await post("/write/api/verify", { token: tokenOf(mails[0], "verify") })).status).toBe(400);
  });
  it("limits link requests to 3 per email", async () => {
    await signup();
    for (let i = 0; i < 3; i++) expect((await post("/write/api/link", { email: "ada@example.org", purpose: "reset" })).status).toBe(200);
    expect((await post("/write/api/link", { email: "ada@example.org", purpose: "reset" })).status).toBe(429);
  });
});

describe("pieces", () => {
  it("saves, lists, submits only with verified email and agreement, deletes drafts, and keeps others out", async () => {
    bind();
    const un = (await signup()).cookie;
    const id = await save(un);
    expect((await post("/write/api/piece/submit", { id, agree: true }, { cookie: un })).status).toBe(403);
    const c = await verified("cy@example.org", "Cy Writer");
    const mine = await save(c);
    expect((await post("/write/api/piece/submit", { id: mine }, { cookie: c })).status).toBe(400);
    for (const p of ["/write/api/piece/save", "/write/api/piece/submit", "/write/api/piece/withdraw", "/write/api/piece/delete"])
      expect((await post(p, { id, agree: true, kind: "note", title: "t", body: "b", lang: "en" }, { cookie: c })).status, p).toBe(404);
    expect((await get(`/write/api/piece?id=${id}`, c)).status).toBe(404);
    expect((await post("/write/api/piece/submit", { id: mine, agree: true }, { cookie: c })).status).toBe(200);
    expect((await post("/write/api/piece/delete", { id: mine }, { cookie: c })).status).toBe(409);
    const list = await (await get("/write/api/pieces", c)).json<{ pieces: { id: number; status: string }[] }>();
    expect(list.pieces).toMatchObject([{ id: mine, status: "pending" }]);
    const d = await save(c);
    expect((await post("/write/api/piece/delete", { id: d }, { cookie: c })).status).toBe(200);
    expect((await post("/write/api/piece/save", { kind: "x", title: "t", body: "b", lang: "en" }, { cookie: c })).status).toBe(400);
  });
  it("approval publishes, sets slug, creates an approved wiki source; edits swap and refresh it; reject keeps the note", async () => {
    bind();
    const c = await verified();
    const id = await publish(c);
    const row = (await env.DB.prepare("SELECT * FROM writings WHERE id = ?1").bind(id).first<Record<string, unknown>>())!;
    expect(row).toMatchObject({ status: "published", slug: `my-song-${id}`, reviewed_by: REV, published_at: NOW });
    const src1 = await env.WIKI.prepare("SELECT status, kind, rights, author, url, exportable FROM kb_sources WHERE id = ?1").bind(row.kb_source_id).first();
    expect(src1).toMatchObject({ status: "approved", kind: "other", rights: "open", author: "Ada Writer", url: `/writings/my-song-${id}`, exportable: 1 });
    expect((await env.WIKI.prepare("SELECT text FROM kb_chunks WHERE source_id = ?1").bind(row.kb_source_id).first<{ text: string }>())!.text).toContain("line one");
    expect(mails.at(-1)!.subject).toMatch(/published/);
    await save(c, { id, title: "New title", body: "new body" });
    expect((await (await get(`/write/api/piece?id=${id}`, c)).json<{ piece: { title: string; hasPendingEdit: boolean } }>()).piece).toMatchObject({ title: "New title", hasPendingEdit: true });
    expect((await (await get("/review/api/writings/queue")).json<{ queue: unknown[] }>()).queue).toHaveLength(0);
    expect((await post("/write/api/piece/submit", { id, agree: true }, { cookie: c })).status).toBe(200);
    const q = (await (await get("/review/api/writings/queue")).json<{ queue: { id: number; kind: string; change: string; title: string; writer: { email: string } }[] }>()).queue;
    expect(q).toMatchObject([{ id, kind: "poem", change: "edit", title: "New title", writer: { email: "ada@example.org" } }]);
    expect(await (await get(`/writings/my-song-${id}`)).text()).toContain("line one");
    expect((await post("/review/api/writings/decide", { id, decision: "approve" })).status).toBe(200);
    const after = (await env.DB.prepare("SELECT title, body, pending_title, kb_source_id FROM writings WHERE id = ?1").bind(id).first<Record<string, unknown>>())!;
    expect(after).toMatchObject({ title: "New title", body: "new body", pending_title: null });
    expect(after.kb_source_id).not.toBe(row.kb_source_id);
    expect((await env.WIKI.prepare("SELECT status FROM kb_sources WHERE id = ?1").bind(row.kb_source_id).first<{ status: string }>())!.status).toBe("withdrawn");
    expect((await env.WIKI.prepare("SELECT status FROM kb_sources WHERE id = ?1").bind(after.kb_source_id).first<{ status: string }>())!.status).toBe("approved");
    const n = await save(c, { kind: "article", title: "Other" });
    await post("/write/api/piece/submit", { id: n, agree: true }, { cookie: c });
    expect((await post("/review/api/writings/decide", { id: n, decision: "reject", note: "Please fix spelling" })).status).toBe(200);
    expect((await (await get(`/write/api/piece?id=${n}`, c)).json<{ piece: { status: string; reviewNote: string } }>()).piece).toMatchObject({ status: "rejected", reviewNote: "Please fix spelling" });
    expect(mails.at(-1)!.text).toContain("Please fix spelling");
    expect((await post("/review/api/writings/decide", { id: n, decision: "approve" })).status).toBe(409);
    expect((await post("/write/api/piece/withdraw", { id }, { cookie: c })).status).toBe(200);
    expect((await env.WIKI.prepare("SELECT status FROM kb_sources WHERE id = ?1").bind(after.kb_source_id).first<{ status: string }>())!.status).toBe("withdrawn");
    expect((await get(`/writings/my-song-${id}`)).status).toBe(404);
  });
  it("the reviewer routes need a reviewer", async () => {
    const r = await post("/review/api/writings/decide", { id: 1, decision: "approve" }, { d: deps({ verifyReviewer: async () => null }) });
    expect(r.status).toBe(401);
  });
});

describe("public pages", () => {
  it("lists published pieces only, escapes and renders marks, 404s drafts and pending", async () => {
    bind();
    const c = await verified();
    const id = await publish(c, { title: "<i>Hi</i> Title", body: "*strong* <script>alert(1)</script>" });
    await save(c, { title: "Secret draft" });
    const pend = await save(c, { title: "Secret pending" });
    await post("/write/api/piece/submit", { id: pend, agree: true }, { cookie: c });
    const slug = (await env.DB.prepare("SELECT slug FROM writings WHERE id = ?1").bind(id).first<{ slug: string }>())!.slug;
    const idx = await (await get("/writings")).text();
    expect(idx).toContain(`/writings/${slug}`);
    expect(idx).toContain("/writings/by/ada-writer");
    expect(idx).not.toContain("Secret");
    expect(idx).not.toContain("<script>alert");
    expect(await (await get("/writings?kind=article")).text()).not.toContain(slug);
    const page = await (await get(`/writings/${slug}`)).text();
    expect(page).toContain("<strong>strong</strong>");
    expect(page).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(page).not.toContain("<script>alert");
    expect(page).toContain("CC BY 4.0");
    expect(page).toContain('property="og:title"');
    expect(page).toContain('id="cbox"'); expect(page).not.toMatch(/cform|WhatsApp number|turnstile/i);
    for (const s of ["secret-draft", "secret-pending", `secret-pending-${pend}`]) expect((await get(`/writings/${s}`)).status).toBe(404);
    const by = await (await get("/writings/by/ada-writer")).text();
    expect(by).toContain(slug); expect(by).not.toContain("Secret");
    expect((await get("/writings/by/nobody")).status).toBe(404);
  });
});

describe("reads", () => {
  const ping = (slug: string, o: { ip?: string; ua?: string; h?: Record<string, string> } = {}) =>
    createApp(deps())(new Request("https://paite.lamkalabs.com/api/writings/read", { method: "POST", body: JSON.stringify({ slug }),
      headers: { "CF-Connecting-IP": o.ip ?? "1.1.1.1", "User-Agent": o.ua ?? "Mozilla/5.0 Firefox", ...o.h },
      cf: { country: "IN", region: "Manipur", city: "Churachandpur" } } as RequestInit), env);
  it("counts once per daily code, skips DNT and bots, stores the place", async () => {
    bind();
    const c = await verified();
    const id = await publish(c);
    const slug = `my-song-${id}`;
    expect((await ping(slug)).status).toBe(200);
    await ping(slug);
    await ping(slug, { ip: "3.3.3.3" });
    expect((await ping(slug, { ip: "4.4.4.4", h: { DNT: "1" } })).status).toBe(204);
    expect((await ping(slug, { ip: "5.5.5.5", ua: "Googlebot/2.1" })).status).toBe(204);
    expect((await ping("nope-1")).status).toBe(404);
    const st = await (await get(`/write/api/stats?id=${id}`, c)).json<{ reads: number; days: { n: number }[]; places: { city: string; n: number }[] }>();
    expect(st.reads).toBe(2);
    expect(st.places).toEqual([{ country: "IN", region: "Manipur", city: "Churachandpur", n: 2 }]);
    expect(st.days).toHaveLength(1);
    expect((await (await get("/write/api/pieces", c)).json<{ pieces: { reads: number }[] }>()).pieces[0].reads).toBe(2);
    expect(await (await get(`/writings/${slug}`)).text()).toContain("2 reads");
  });
});

describe("comments", () => {
  const comment = (slug: string, o: Record<string, unknown> = {}, cookie?: string, ip = "7.7.7.7") =>
    post("/api/writings/comment", { slug, body: "Lovely *piece*", ...o }, { cookie, ip });
  const report = (id: unknown, cookie?: string) => post("/api/writings/comment/report", { id }, { cookie });
  const READER = "reader@example.org";
  async function setup() {
    bind();
    const c = await verified();
    const id = await publish(c);
    const reader = await verified(READER, "Reader One");
    return { c, id, slug: `my-song-${id}`, reader };
  }

  it("needs a signed-in account (401), a confirmed email (403) and not blocked (403), same-site only", async () => {
    bind();
    const c = await verified();
    const id = await publish(c), slug = `my-song-${id}`;
    const r0 = await comment(slug);
    expect(r0.status).toBe(401); expect((await r0.json<{ error: string }>()).error).toBe("sign_in");
    const un = (await signup("new@example.org", "New Reader")).cookie;
    const r1 = await comment(slug, {}, un);
    expect(r1.status).toBe(403); expect((await r1.json<{ error: string }>()).error).toBe("verify_email");
    expect((await report(1, un)).status).toBe(403);
    expect((await report(1)).status).toBe(401);
    const ok = await verified("ok@example.org", "Okay Reader");
    expect((await post("/api/writings/comment", { slug, body: "x" }, { cookie: ok, origin: "https://evil.example" })).status).toBe(403);
    await env.DB.prepare("UPDATE writers SET blocked_at = 1 WHERE email = 'ok@example.org'").run();
    const r2 = await comment(slug, {}, ok);
    expect(r2.status).toBe(403); expect((await r2.json<{ error: string }>()).error).toBe("blocked");
    expect((await report(1, ok)).status).toBe(403);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM writing_comments").first<{ n: number }>())!.n).toBe(0);
  });
  it("takes the name from the account, keeps line breaks, rejects bad bodies, shows no email or phone anywhere public", async () => {
    const { c, id, slug, reader } = await setup();
    for (const body of ["", "   ", "x".repeat(1001), "bad \u0001 char", 5]) expect((await comment(slug, { body }, reader)).status, String(body)).toBe(400);
    expect((await comment("nope-1", {}, reader)).status).toBe(400);
    const r = await comment(slug, { name: "Spoofed", phone: "+911234567890", body: "line *one*\r\nline two\n\n\n\n\nthird" }, reader);
    expect(r.status).toBe(200);
    const got = (await r.json<{ comment: { name: string; body: string; id: number } }>()).comment;
    expect(got).toMatchObject({ name: "Reader One", body: "line *one*\nline two\n\nthird" });
    const row = (await env.DB.prepare("SELECT name, phone_cipher, writer_id FROM writing_comments").first<{ name: string; phone_cipher: string | null; writer_id: number }>())!;
    expect(row).toMatchObject({ name: "Reader One", phone_cipher: null });
    expect(row.writer_id).toBe((await env.DB.prepare("SELECT id FROM writers WHERE email = ?1").bind(READER).first<{ id: number }>())!.id);
    // A later name change does not rewrite what was stored.
    await post("/write/api/profile", { name: "Renamed Reader", bio: "" }, { cookie: reader });
    const page = await (await get(`/writings/${slug}`)).text();
    expect(page).toContain("Reader One"); expect(page).not.toContain("Renamed Reader"); expect(page).not.toContain("Spoofed");
  });
  it("renders breaks on the public page and keeps email and phone out of public HTML and the writer API", async () => {
    const { c, id, slug, reader } = await setup();
    await comment(slug, { body: "line *one*\nline two" }, reader);
    const page = await (await get(`/writings/${slug}`)).text();
    expect(page).toContain("line <strong>one</strong><br>line two");
    expect(page).toContain('data-id="1"');
    for (const t of [page, await (await get("/writings")).text(), await (await get(`/write/api/comments?id=${id}`, c)).text(), await (await get(`/write/api/pieces`, c)).text()]) {
      expect(t).not.toContain(READER); expect(t).not.toContain("@example.org"); expect(t).not.toContain("1234567890"); expect(t).not.toContain("phone");
    }
    expect(await (await get(`/write/api/comments?id=${id}`, c)).text()).toContain("Reader One");
  });
  it("limits to 5 an hour and 30 a day per piece, per account", async () => {
    const { slug, reader } = await setup();
    for (let i = 0; i < 5; i++) expect((await comment(slug, {}, reader)).status).toBe(200);
    const r = await comment(slug, {}, reader);
    expect(r.status).toBe(429);
    expect((await r.json<{ error: string }>()).error).toBe("rate_limited");
    const other = await verified("two@example.org", "Reader Two");
    expect((await comment(slug, {}, other)).status).toBe(200);
    clock += 61 * 60_000;
    for (let k = 0; k < 5; k++) { clock += 61 * 60_000; for (let i = 0; i < 5; i++) await comment(slug, {}, reader); }
    clock += 61 * 60_000;
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM writing_comments WHERE writer_id = (SELECT id FROM writers WHERE email = ?1)").bind(READER).first<{ n: number }>())!.n).toBe(30);
    expect((await comment(slug, {}, reader)).status).toBe(429);
  });
  it("reports are one per account; only the first report emails the owners", async () => {
    const { c, slug, reader } = await setup();
    const cid = (await (await comment(slug, { body: "rude words" }, reader)).json<{ comment: { id: number } }>()).comment.id;
    const before = mails.length;
    expect((await report(cid, c)).status).toBe(200);
    expect((await report(cid, c)).status).toBe(200);
    const sent = mails.slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toEqual(["owner@example.org"]);
    expect(sent[0].subject).toMatch(/reported/);
    expect(sent[0].text).toContain("rude words"); expect(sent[0].text).toContain(`/writings/${slug}`); expect(sent[0].text).toContain("My Song");
    expect((await report(cid, reader)).status).toBe(200);
    expect(mails.slice(before)).toHaveLength(1);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM writing_comment_reports").first<{ n: number }>())!.n).toBe(2);
    expect((await report(9999, c)).status).toBe(404);
    expect((await report("x", c)).status).toBe(404);
  });
  it("reviewers see email and report counts, reported first, then newest; old rows keep a readable phone", async () => {
    const { c, id, slug, reader } = await setup();
    const sealed = await encryptWith(env, "writing_comments.phone", "+911234567890");
    await env.DB.prepare("INSERT INTO writing_comments (writing_id, name, phone_cipher, phone_iv, body, created_at) VALUES (?1, 'Old Timer', ?2, ?3, 'old row', ?4)").bind(id, sealed.cipher, sealed.iv, NOW - 100_000).run();
    await comment(slug, { body: "first" }, reader); clock += 1000;
    const second = (await (await comment(slug, { body: "second" }, reader)).json<{ comment: { id: number } }>()).comment.id;
    clock += 1000;
    const third = (await (await comment(slug, { body: "third" }, reader)).json<{ comment: { id: number } }>()).comment.id;
    await report(second, c);
    const rv = (await (await get("/review/api/writings/comments?limit=50")).json<{ comments: { body: string; email: string | null; reports: number; phone: string | null; writerId: number | null }[] }>()).comments;
    expect(rv.map((x) => x.body)).toEqual(["second", "third", "first", "old row"]);
    expect(rv[0]).toMatchObject({ email: READER, reports: 1, phone: null });
    expect(typeof rv[0].writerId).toBe("number");
    expect(rv[3]).toMatchObject({ email: null, reports: 0, phone: "+911234567890", writerId: null });
    expect(third).toBeGreaterThan(second);
    const rw = await (await get(`/write/api/comments?id=${id}`, c)).text();
    expect(rw).not.toContain("1234567890"); expect(rw).not.toContain(READER);
  });
  it("the writer deletes comments on their own pieces only; reviewers delete any", async () => {
    bind();
    const a = await verified();
    const b = await verified("bo@example.org", "Bo Writer");
    const ia = await publish(a);
    await comment(`my-song-${ia}`, {}, b);
    await comment(`my-song-${ia}`, { body: "second" }, b);
    const cid = (await env.DB.prepare("SELECT id FROM writing_comments ORDER BY id").all<{ id: number }>()).results.map((x) => x.id);
    expect((await post("/write/api/comment/delete", { id: cid[0] }, { cookie: b })).status).toBe(404);
    expect((await post("/write/api/comment/delete", { id: cid[0] }, { cookie: a })).status).toBe(200);
    expect((await post("/review/api/writings/comment/delete", { id: cid[1] })).status).toBe(200);
    expect(await (await get(`/writings/my-song-${ia}`)).text()).not.toContain("Bo Writer");
    expect((await (await get(`/write/api/comments?id=${ia}`, a)).json<{ comments: unknown[] }>()).comments).toHaveLength(0);
  });
});

describe("sign-in redirect (?next=)", () => {
  const win: { WriteNext?: { safe: (v: unknown) => string | null } } = {};
  new Function("window", nextJs)(win);
  it("accepts only /writings/ paths on this site", () => {
    const safe = win.WriteNext!.safe;
    expect(safe("/writings/my-song-3")).toBe("/writings/my-song-3");
    expect(safe("/writings/my-song-3#comment")).toBe("/writings/my-song-3#comment");
    expect(safe("/writings/by/ada-writer")).toBe("/writings/by/ada-writer");
    for (const bad of ["/writings", "/writings/", "//evil.example/writings/x", "https://evil.example/writings/x", "/write/", "/review", "/writings/x?y=1", "/writings/../review", "/writings/x#<script>", "javascript:alert(1)", "/\\evil.example", null, 5, ""]) expect(safe(bad), String(bad)).toBeNull();
  });
});

describe("reviewer edits and the log", () => {
  const rev = (path: string, body: unknown, o: Parameters<typeof post>[2] = {}) => post("/review/api/writings/" + path, body, o);
  const edit = (id: number, o: Record<string, unknown> = {}) => rev("edit", { id, title: "My *Song*", body: "line one\nline two\nline three", kind: "article", lang: "pck", note: "fixed list", ...o });
  const row = (id: number) => env.DB.prepare("SELECT * FROM writings WHERE id = ?1").bind(id).first<Record<string, unknown>>();
  const logs = async () => (await env.DB.prepare("SELECT * FROM writing_log ORDER BY id").all<Record<string, unknown>>()).results;
  const src = (id: unknown) => env.WIKI.prepare("SELECT status, url FROM kb_sources WHERE id = ?1").bind(id).first<{ status: string; url: string | null }>();
  beforeEach(bind);

  it("only reviewers can edit, only published pieces", async () => {
    const c = await verified();
    const id = await publish(c), draft = await save(c, { title: "Draft" });
    const body = { id, title: "T", body: "b", kind: "poem", lang: "pck" };
    expect((await rev("edit", body, { cookie: c, d: deps({ verifyReviewer: async () => null }) })).status).toBe(401);
    expect((await rev("edit", body, { d: deps({ verifyReviewer: async () => null }) })).status).toBe(401);
    for (const bad of [{ title: "" }, { body: "" }, { kind: "essay" }, { lang: "xx" }, { id: "1" }, { note: "x".repeat(301) }]) expect((await edit(id, bad)).status, JSON.stringify(bad)).toBe(400);
    expect((await edit(id, { title: "My *Song*", body: "line one\nline two", kind: "poem" })).status).toBe(400);
    expect((await edit(draft)).status).toBe(409);
    expect((await edit(9999)).status).toBe(404);
    expect((await row(id))!.body).toBe("line one\nline two");
  });
  it("saves at once and logs a readable summary with the old values and the reviewer's name", async () => {
    const c = await verified();
    const id = await publish(c);
    clock += 5000;
    expect((await edit(id)).status).toBe(200);
    expect(await row(id)).toMatchObject({ title: "My *Song*", body: "line one\nline two\nline three", kind: "article", updated_at: NOW + 5000 });
    const l = (await logs()).find((x) => x.action === "edit")!;
    expect(l).toMatchObject({ writing_id: id, reviewer_email: REV, old_title: "My *Song*", old_body: "line one\nline two", old_kind: "poem", old_lang: "pck", created_at: NOW + 5000,
      summary: "Edited body (+11/\u22120 characters), kind poem \u2192 article. Note: fixed list" });
    expect(l.reviewer_name).toBe(await reviewerName(env, REV));
    const log = (await (await get(`/review/api/writings/log?id=${id}`)).json<{ log: { action: string; reviewer: string; canRestore: boolean }[] }>()).log;
    expect(log.map((x) => x.action)).toEqual(["edit", "approve"]);
    expect(log.map((x) => x.canRestore)).toEqual([true, false]);
    expect(log[0].reviewer).toBe(l.reviewer_name);
  });
  it("lists and finds published pieces and opens any piece", async () => {
    const c = await verified();
    const id = await publish(c), draft = await save(c, { title: "Hidden draft" });
    const found = async (q: string) => (await (await get(`/review/api/writings/published?q=${encodeURIComponent(q)}`)).json<{ pieces: { id: number; writer: { name: string }; slug: string }[] }>()).pieces;
    expect((await found("")).map((p) => p.id)).toEqual([id]);
    expect((await found("song")).map((p) => p.id)).toEqual([id]);
    expect((await found("Ada")).map((p) => p.id)).toEqual([id]);
    expect(await found("zzz")).toEqual([]); expect(await found("%")).toEqual([]);
    expect((await (await get(`/review/api/writings/piece?id=${draft}`)).json<{ piece: { status: string; body: string } }>()).piece.status).toBe("draft");
    expect((await get("/review/api/writings/piece?id=9999")).status).toBe(404);
  });
  it("refreshes the wiki source only for sources made by the approval; leaves external sources alone", async () => {
    const c = await verified();
    const id = await publish(c), before = (await row(id))!.kb_source_id as number;
    expect((await edit(id, { body: "brand new text here" })).status).toBe(200);
    const after = (await row(id))!.kb_source_id as number;
    expect(after).not.toBe(before);
    expect(await src(before)).toMatchObject({ status: "withdrawn" });
    expect(await src(after)).toMatchObject({ status: "approved", url: `/writings/my-song-${id}` });
    expect((await env.WIKI.prepare("SELECT text FROM kb_chunks WHERE source_id = ?1").bind(after).first<{ text: string }>())!.text).toContain("brand new text");
    const ext = await addSource(env, { kind: "article", title: "External", language: "pck", rights: "open", url: "https://example.org/x" }, REV, NOW);
    await env.WIKI.prepare("UPDATE kb_sources SET status = 'approved' WHERE id = ?1").bind(ext).run();
    await env.DB.prepare("UPDATE writings SET kb_source_id = ?2 WHERE id = ?1").bind(id, ext).run();
    expect((await edit(id, { body: "yet another text" })).status).toBe(200);
    expect((await row(id))!.kb_source_id).toBe(ext);
    expect(await src(ext)).toMatchObject({ status: "approved", url: "https://example.org/x" });
  });
  it("emails the writer except placeholder .invalid addresses", async () => {
    const c = await verified();
    const id = await publish(c);
    const n = mails.length;
    await edit(id);
    expect(mails).toHaveLength(n + 1);
    expect(mails.at(-1)).toMatchObject({ to: "ada@example.org", subject: expect.stringMatching(/reviewer edited/) });
    expect(mails.at(-1)!.text).toContain(`/writings/my-song-${id}`); expect(mails.at(-1)!.text).toContain("fixed list");
    await env.DB.prepare("UPDATE writers SET email = 'ghost@placeholder.invalid'").run();
    await edit(id, { body: "again different" });
    expect(mails).toHaveLength(n + 1);
    expect((await row(id))!.body).toBe("again different");
  });
  it("restores an earlier version and logs the restore, which can be restored too", async () => {
    const c = await verified();
    const id = await publish(c);
    await edit(id);
    const editLog = (await logs()).find((x) => x.action === "edit")!;
    expect((await rev("restore", { logId: (await logs()).find((x) => x.action === "approve")!.id })).status).toBe(404);
    expect((await rev("restore", { logId: "x" })).status).toBe(400);
    expect((await rev("restore", { logId: editLog.id })).status).toBe(200);
    expect(await row(id)).toMatchObject({ title: "My *Song*", body: "line one\nline two", kind: "poem", lang: "pck" });
    const r = (await logs()).find((x) => x.action === "restore")!;
    expect(r).toMatchObject({ writing_id: id, old_body: "line one\nline two\nline three", old_kind: "article", reviewer_email: REV });
    expect(r.summary).toMatch(/^Restored /);
    expect((await rev("restore", { logId: r.id })).status).toBe(200);
    expect(await row(id)).toMatchObject({ body: "line one\nline two\nline three", kind: "article" });
    await post("/write/api/piece/withdraw", { id }, { cookie: c });
    expect((await rev("restore", { logId: r.id })).status).toBe(409);
  });
  it("logs every other reviewer action", async () => {
    const c = await verified();
    const id = await publish(c);
    const n = await verified("nell@example.org", "Nell Reader");
    const cid = (await (await post("/api/writings/comment", { slug: `my-song-${id}`, body: "x".repeat(120) }, { cookie: n })).json<{ comment: { id: number } }>()).comment.id;
    const wid = (await env.DB.prepare("SELECT id FROM writers WHERE email = 'nell@example.org'").first<{ id: number }>())!.id;
    await rev("comment/delete", { id: cid });
    await rev("block", { writerId: wid, blocked: true });
    await rev("block", { writerId: wid, blocked: false });
    await rev("avatar/delete", { writerId: wid });
    const p2 = await save(c, { title: "Second" });
    await post("/write/api/piece/submit", { id: p2, agree: true }, { cookie: c });
    await rev("decide", { id: p2, decision: "reject", note: "Too short" });
    const all = await logs();
    expect(all.map((x) => x.action)).toEqual(["approve", "comment_delete", "block", "unblock", "avatar_remove", "reject"]);
    expect(all[1]).toMatchObject({ writing_id: id, writer_id: wid, comment_id: cid });
    expect(all[1].summary).toBe("Deleted a comment by Nell Reader: " + "x".repeat(80));
    expect(all[2]).toMatchObject({ writer_id: wid, writing_id: null });
    expect(all[5].summary).toContain("Too short");
    expect(all[5]).toMatchObject({ writing_id: p2 });
    for (const x of all) expect(x.reviewer_name).toBe(await reviewerName(env, REV));
  });
  it("the public page says Edited after a reviewer edit, with no reviewer name or email", async () => {
    const c = await verified();
    const id = await publish(c), slug = `my-song-${id}`;
    expect(await (await get(`/writings/${slug}`)).text()).not.toContain("Edited");
    clock += 86_400_000 * 2;
    await edit(id);
    const page = await (await get(`/writings/${slug}`)).text();
    expect(page).toContain(`Edited ${new Date(clock).toISOString().slice(0, 10)}`);
    expect(page).not.toContain(REV);
    const name = await reviewerName(env, REV);
    if (name && name.length > 4) expect(page).not.toContain(name);
    expect(page).not.toContain("fixed list");
  });
});

describe("Panlate and pictures", () => {
  const webp = (n = 1000) => { const b = new Uint8Array(n).fill(1); b.set([..."RIFF"].map((c) => c.charCodeAt(0)), 0); b.set([..."WEBP"].map((c) => c.charCodeAt(0)), 8); return b; };
  const up = (cookie: string, body: BodyInit, type = "image/webp") => call("/write/api/avatar", { method: "POST", headers: { "content-type": type, "X-Consent": "photo", "CF-Connecting-IP": "1.1.1.1", Cookie: cookie }, body }, deps());
  let seq = 0;
  async function clip(name: string | null, status: string, phone = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa") {
    const n = ++seq;
    const [sid] = await addSentences("s" + n), s = { id: sid };
    const r = await env.DB.prepare("INSERT INTO reviews (sentence_id, reviewer_email, decision, final_paite) VALUES (?1, 'rev@example.org', 'accept', 'x') RETURNING id").bind(s.id).first<{ id: number }>();
    await env.DB.prepare("INSERT INTO recordings (review_id, sentence_id, paite, phone_id, contributor_name, r2_key, mime, bytes, duration_ms, consent, status, created_at) VALUES (?1, ?2, 'x', ?3, ?4, ?5, 'audio/webm', 10, 1000, 'CC-BY-4.0', ?6, ?7)")
      .bind(r!.id, s.id, phone, name, "k" + n, status, `2026-11-${String(10 + (n % 20)).padStart(2, "0")} 00:00:00`).run();
  }
  beforeEach(bind);
  const page = async () => (await get("/writings")).text();

  it("groups published writers, counts, orders by latest, ignores drafts and pending", async () => {
    const a = await verified("ada@example.org", "Ada Poet");
    const b = await verified("bo@example.org", "Bo <b>Essay</b>");
    await publish(a); clock += 1000; await publish(a, { title: "Two" });
    clock += 1000; await publish(b, { kind: "article", title: "Think" });
    await save(a, { kind: "poem", title: "Draft only" });
    const pend = await save(b, { kind: "poem", title: "Pending" });
    await post("/write/api/piece/submit", { id: pend, agree: true }, { cookie: b });
    const h = await page();
    const lavui = h.slice(h.indexOf("Lavui · Poems</h3>"), h.indexOf("Laigelh / Thugelh · Articles</h3>"));
    expect(lavui).toContain("Ada Poet"); expect(lavui).toContain("2 poems"); expect(lavui).not.toContain("Essay");
    const art = h.slice(h.indexOf("Laigelh / Thugelh · Articles</h3>"));
    expect(art).toContain("1 piece"); expect(art).toContain("Bo &lt;b&gt;Essay&lt;/b&gt;"); expect(art).not.toContain("<b>Essay</b>");
    expect(art).toContain('href="/writings/by/'); expect(h).toContain("Panlate"); expect(h).toContain("The people behind Laikung Pa'n");
    expect(h.indexOf("Panlate")).toBeLessThan(h.indexOf('class="wtabs"'));
    expect(h).toContain("Lavui · Poems</a>");
    expect(h).toContain('class="pav"'); expect(h).toContain(">AP<");
  });
  it("lists voice contributors by accepted recordings and public name only; no phone ids", async () => {
    await clip("Zam  Lian", "accepted", "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"); await clip("zam lian", "accepted"); await clip("Pending Pat", "pending"); await clip("Rejected Rae", "rejected"); await clip(null, "accepted"); await clip("  ", "accepted");
    const h = await page();
    const aw = h.slice(h.indexOf("Aw · Voice</h3>"));
    expect(aw).toContain("2 recordings"); expect(aw).not.toMatch(/Pending Pat|Rejected Rae/);
    expect((aw.match(/<li>/g) ?? []).length).toBe(1);
    expect(h).not.toMatch(/aaaaaaaa-aaaa|bbbbbbbb-bbbb/);
  });
  it("shows no Panlate when nobody contributed, and caps a row at 24 with +N more", async () => {
    expect(await page()).not.toContain('id="h-panlate"');
    for (let i = 0; i < 26; i++) await clip("Voice " + String.fromCharCode(65 + i) + String.fromCharCode(97 + i), "accepted", `p${i}`);
    const aw = (await page()).split("Aw · Voice</h3>")[1];
    expect((aw.match(/<li>/g) ?? []).length).toBe(24); expect(aw).toContain("+2 more");
  });
  it("takes a WebP picture, replaces the old object, serves it publicly, shows it in Panlate", async () => {
    const c = await verified("ada@example.org", "Ada Poet");
    await publish(c);
    expect((await up(c, webp())).status).toBe(200);
    const k1 = (await env.DB.prepare("SELECT avatar_key FROM writers").first<{ avatar_key: string }>())!.avatar_key;
    expect(k1).toMatch(/^avatars\/w\d+-[0-9a-f]{16}\.webp$/);
    const g = await get("/" + k1);
    expect(g.status).toBe(200); expect(g.headers.get("content-type")).toBe("image/webp"); expect(g.headers.get("cache-control")).toContain("max-age=31536000");
    expect((await g.arrayBuffer()).byteLength).toBe(1000);
    expect(await page()).toContain(`<img src="/${k1}" alt="Ada Poet" width="64" height="64" loading="lazy"`);
    expect((await (await get("/write/api/me", c)).json<{ writer: { avatar: string } }>()).writer.avatar).toBe("/" + k1);
    expect((await up(c, webp())).status).toBe(200);
    const k2 = (await env.DB.prepare("SELECT avatar_key FROM writers").first<{ avatar_key: string }>())!.avatar_key;
    expect(k2).not.toBe(k1);
    expect(await env.WIKI_FILES.get(k1)).toBeNull(); expect(await env.WIKI_FILES.get(k2)).not.toBeNull();
    expect((await get("/" + k1)).status).toBe(404);
    expect((await post("/write/api/avatar/delete", {}, { cookie: c })).status).toBe(200);
    expect(await env.WIKI_FILES.get(k2)).toBeNull();
    expect((await env.DB.prepare("SELECT avatar_key FROM writers").first<{ avatar_key: string | null }>())!.avatar_key).toBeNull();
  });
  it("refuses wrong type, wrong magic bytes, oversize, signed-out and over-limit uploads", async () => {
    const c = await verified();
    expect((await up(c, webp(), "image/png")).status).toBe(400);
    expect((await up(c, new Uint8Array(1000).fill(1))).status).toBe(400);
    expect((await up(c, webp(200 * 1024 + 1))).status).toBe(413);
    expect((await call("/write/api/avatar", { method: "POST", headers: { "content-type": "image/webp" }, body: webp() }, deps())).status).toBe(401);
    expect((await get("/avatars/w1-0123456789abcdef.webp")).status).toBe(404);
    expect((await get("/avatars/..%2Fx")).status).toBe(404);
    expect(await env.DB.prepare("SELECT avatar_key FROM writers").first()).toEqual({ avatar_key: null });
    for (let i = 0; i < 7; i++) await up(c, webp());
    expect((await up(c, webp())).status).toBe(429);
  });
  it("lets a reviewer remove a picture", async () => {
    const c = await verified();
    await up(c, webp());
    const w = (await env.DB.prepare("SELECT id, avatar_key FROM writers").first<{ id: number; avatar_key: string }>())!;
    expect((await post("/review/api/writings/avatar/delete", { writerId: "x" })).status).toBe(400);
    expect((await post("/review/api/writings/avatar/delete", { writerId: 9999 })).status).toBe(404);
    expect((await post("/review/api/writings/avatar/delete", { writerId: w.id })).status).toBe(200);
    expect(await env.WIKI_FILES.get(w.avatar_key)).toBeNull();
    expect(await env.DB.prepare("SELECT avatar_key FROM writers").first()).toEqual({ avatar_key: null });
  });
});

describe("licence line", () => {
  beforeEach(bind);
  it("says CC BY for writers' pieces and permission for pieces shared with the author's permission", async () => {
    const cookie = await verified();
    const id = await publish(cookie);
    const slug = (await env.DB.prepare("SELECT slug FROM writings WHERE id = ?1").bind(id).first<{ slug: string }>())!.slug;
    const open = await (await get(`/writings/${slug}`)).text();
    expect(open).toContain("CC BY 4.0 — you may reuse this");
    await env.DB.prepare("UPDATE writings SET licence = 'permission' WHERE id = ?1").bind(id).run();
    const perm = await (await get(`/writings/${slug}`)).text();
    expect(perm).not.toContain("CC BY 4.0");
    expect(perm).toContain("Published here with the permission of Ada Writer");
    await env.DB.prepare("UPDATE writers SET honorific = 'Pu'").run();
    expect(await (await get(`/writings/${slug}`)).text()).toContain("permission of Pu Ada Writer");
  });
  it("profile accepts Pu, Pi and none, and rejects other values", async () => {
    const cookie = await verified();
    const prof = (honorific: unknown) => post("/write/api/profile", { name: "Ada Writer", bio: "", honorific }, { cookie });
    expect((await prof("Pi")).status).toBe(200);
    expect((await (await get("/write/api/me", cookie)).json<{ writer: { honorific: string | null } }>()).writer.honorific).toBe("Pi");
    expect((await prof("Pu")).status).toBe(200);
    expect((await prof("")).status).toBe(200);
    expect((await (await get("/write/api/me", cookie)).json<{ writer: { honorific: string | null } }>()).writer.honorific).toBeNull();
    expect((await prof("Dr")).status).toBe(400);
  });
});
