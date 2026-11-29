import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/index";
import { addSentences, call, fakeDeps, NOW } from "./helpers";
import { verifyWriter } from "../src/writer";
import { decryptWith, encryptWith } from "../src/seal";
import { encryptSecret } from "../src/ai";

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
    expect(page).toContain("Only the site's reviewers can see it.");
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
  const comment = (slug: string, o: Record<string, unknown> = {}, ip = "7.7.7.7", d = deps()) =>
    post("/api/writings/comment", { slug, name: "Reader", phone: "+91 (123) 456-7890", body: "Lovely *piece*", turnstileToken: "t", ...o }, { ip, d });
  it("validates, checks Turnstile, encrypts the phone, hides it from public and writer, shows it to reviewers", async () => {
    bind();
    const c = await verified();
    const id = await publish(c);
    const slug = `my-song-${id}`;
    expect((await comment(slug, { phone: "123" })).status).toBe(400);
    expect((await comment(slug, { name: "R" })).status).toBe(400);
    expect((await comment(slug, { body: "" })).status).toBe(400);
    expect((await comment("nope-1")).status).toBe(400);
    expect((await comment(slug, {}, "7.7.7.7", deps({ verifyTurnstile: async () => false }))).status).toBe(403);
    const r = await comment(slug);
    expect(r.status).toBe(200);
    expect(await r.text()).not.toContain("1234567890");
    const row = (await env.DB.prepare("SELECT phone_cipher, phone_iv FROM writing_comments").first<{ phone_cipher: string; phone_iv: string }>())!;
    expect(row.phone_cipher).not.toContain("1234567890");
    expect(await decryptWith(env, "writing_comments.phone", row.phone_cipher, row.phone_iv)).toBe("+911234567890");
    const page = await (await get(`/writings/${slug}`)).text();
    expect(page).toContain("Reader"); expect(page).toContain("<strong>piece</strong>"); expect(page).not.toContain("1234567890");
    const mine = await (await get(`/write/api/comments?id=${id}`, c)).text();
    expect(mine).toContain("Reader"); expect(mine).not.toContain("1234567890"); expect(mine).not.toContain("phone");
    const rv = await (await get("/review/api/writings/comments?limit=50")).json<{ comments: { phone: string; slug: string; title: string; writerId: number }[] }>();
    expect(rv.comments[0]).toMatchObject({ phone: "+911234567890", slug, title: "My *Song*" });
    expect(typeof rv.comments[0].writerId).toBe("number");
  });
  it("limits to 5 an hour per address", async () => {
    bind();
    const c = await verified();
    const id = await publish(c);
    for (let i = 0; i < 5; i++) expect((await comment(`my-song-${id}`)).status).toBe(200);
    const r = await comment(`my-song-${id}`);
    expect(r.status).toBe(429);
    expect((await r.json<{ error: string }>()).error).toBe("rate_limited");
    expect((await comment(`my-song-${id}`, {}, "8.8.8.8")).status).toBe(200);
  });
  it("the writer deletes comments on their own pieces only; reviewers delete any", async () => {
    bind();
    const a = await verified();
    const b = await verified("bo@example.org", "Bo Writer");
    const ia = await publish(a);
    await comment(`my-song-${ia}`);
    await comment(`my-song-${ia}`, { body: "second" }, "8.8.8.8");
    const cid = (await env.DB.prepare("SELECT id FROM writing_comments ORDER BY id").all<{ id: number }>()).results.map((x) => x.id);
    expect((await post("/write/api/comment/delete", { id: cid[0] }, { cookie: b })).status).toBe(404);
    expect((await post("/write/api/comment/delete", { id: cid[0] }, { cookie: a })).status).toBe(200);
    expect((await post("/review/api/writings/comment/delete", { id: cid[1] })).status).toBe(200);
    expect(await (await get(`/writings/my-song-${ia}`)).text()).not.toContain("Reader");
    expect((await (await get(`/write/api/comments?id=${ia}`, a)).json<{ comments: unknown[] }>()).comments).toHaveLength(0);
  });
});

describe("Panlate and pictures", () => {
  const webp = (n = 1000) => { const b = new Uint8Array(n).fill(1); b.set([..."RIFF"].map((c) => c.charCodeAt(0)), 0); b.set([..."WEBP"].map((c) => c.charCodeAt(0)), 8); return b; };
  const up = (cookie: string, body: BodyInit, type = "image/webp") => call("/write/api/avatar", { method: "POST", headers: { "content-type": type, "CF-Connecting-IP": "1.1.1.1", Cookie: cookie }, body }, deps());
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
    expect(await page()).not.toContain("Panlate");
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
