import { env } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import wrangler from "../wrangler.jsonc?raw";
import dictJs from "../public/dict.js?raw";
import { dtop } from "../src/dtop";
import { PACKS, answerSayRequests, seedPacks } from "../src/say";
import { addSentences, call, fakeDeps, makeAccount, NOW, PHONE_A, PHONE_B, session } from "./helpers";

async function verified(english: string, paite: string, decision = "accept", undone = false, status = "verified") {
  const [sid] = await addSentences(english);
  await env.DB.prepare("UPDATE sentences SET status = ?2 WHERE id = ?1").bind(sid, status).run();
  const a = await env.DB.prepare("INSERT INTO answers (sentence_id, phone_id, paite, register, status) VALUES (?1, 'p', ?2, 'both', 'accepted') RETURNING id").bind(sid, paite).first<{ id: number }>();
  await env.DB.prepare("INSERT INTO reviews (sentence_id, reviewer_email, decision, accepted_answer_id, final_paite, undone_at) VALUES (?1, 'rev@example.org', ?4, ?2, ?3, ?5)").bind(sid, a!.id, paite, decision, undone ? "2026-01-01" : null).run();
  return sid;
}
const get = async (q: string) => { const r = await call("/api/say?q=" + encodeURIComponent(q)); return { r, j: (await r.json()) as any }; };
const ask = async (phone: string, english: string, extra: RequestInit & { account?: string } = {}, body: Record<string, unknown> = {}) =>
  call("/api/say/ask", { method: "POST", session: await session(phone), body: JSON.stringify({ english, ...body }), ...extra, account: extra.account ?? false });

describe("/api/say", () => {
  it("shows verified pairs only, no session needed, cached", async () => {
    await verified("I miss you very much", "Kei nang ka ngaihdam");
    await verified("I miss you today", "Unreviewed paite", "accept", false, "open");
    await verified("I miss you again", "Undone paite", "accept", true);
    const { r, j } = await get("miss you");
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("public, max-age=60");
    const texts = j.pairs.map((p: any) => p.paite);
    expect(texts).toContain("Kei nang ka ngaihdam");
    expect(texts).not.toContain("Unreviewed paite");
    expect(texts).not.toContain("Undone paite");
    expect(j.pairs[0].href).toContain("/say?q=");
    expect(j.asked).toBeNull();
  });
  it("words come from the dictionary", async () => {
    const { j } = await get("water");
    expect(j.words.length).toBeGreaterThan(0);
    expect(j.words[0].href).toMatch(/^\/dictionary\//);
  });
  it("reports how many asked", async () => {
    await ask(PHONE_A, "How are the cows");
    await ask(PHONE_B, "How are the cows");
    const { j } = await get("How are the cows");
    expect(j.asked).toEqual({ count: 2 });
  });
  it("q too short or too long is 400", async () => {
    expect((await get("a")).r.status).toBe(400);
    expect((await get("x".repeat(201))).r.status).toBe(400);
    expect((await call("/api/say")).status).toBe(400);
  });
});

describe("/api/say/ask", () => {
  it("needs a session", async () => {
    expect((await call("/api/say/ask", { method: "POST", body: JSON.stringify({ english: "Hello there" }) })).status).toBe(401);
  });
  it("records a want, bumps the count from another phone, one open request per phone", async () => {
    const a = await ask(PHONE_A, "Where is the bus?");
    expect(await a.json()).toEqual({ ok: true, already: false });
    expect(await (await ask(PHONE_A, "where is the  bus?")).json()).toEqual({ ok: true, already: true });
    await ask(PHONE_B, "Where is the bus?");
    const w = await env.DB.prepare("SELECT ask_count FROM chat_wants WHERE english_key = 'where is the bus?'").first<{ ask_count: number }>();
    expect(w!.ask_count).toBe(2);
    expect((await env.DB.prepare("SELECT count(*) n FROM say_requests").first<{ n: number }>())!.n).toBe(2);
  });
  it("rejects bad english", async () => {
    expect((await ask(PHONE_A, "x")).status).toBe(400);
    expect((await ask(PHONE_A, "12345")).status).toBe(400);
  });
  it("email_me only for a signed-in verified email", async () => {
    const ok = await makeAccount({ email: "a@example.org" });
    const unverified = await makeAccount({ email: "b@example.org", verified: false });
    await ask(PHONE_A, "Line one", { account: ok.cookie }, { email: true });
    await ask(PHONE_A, "Line two", { account: unverified.cookie }, { email: true });
    await ask(PHONE_A, "Line three", {}, { email: true });
    await ask(PHONE_A, "Line four", { account: ok.cookie }, { email: false });
    const { results } = await env.DB.prepare("SELECT english, email_me, writer_id FROM say_requests ORDER BY id").all<any>();
    expect(results.map((r) => r.email_me)).toEqual([1, 0, 0, 0]);
    expect(results[0].writer_id).toBe(ok.id);
    expect(results[2].writer_id).toBeNull();
  });
  it("rate limits: 10 per phone a day, 30 per ip a day", async () => {
    for (let i = 0; i < 10; i++) expect((await ask(PHONE_A, `Question number ${i}`)).status).toBe(200);
    expect((await ask(PHONE_A, "One question too many")).status).toBe(429);
  });
  it("ip limit", async () => {
    const { hashIp } = await import("../src/apply");
    const h = await hashIp("unknown", env.SESSION_SECRET);
    for (let i = 0; i < 30; i++) await env.DB.prepare("INSERT INTO say_requests (english_key, english, phone_id, created_at, ip_hash) VALUES (?1, ?1, ?2, ?3, ?4)").bind("k" + i, "ph" + i, NOW, h).run();
    expect((await ask(PHONE_B, "Another line please")).status).toBe(429);
  });
});

describe("answering", () => {
  const mailer = () => { const send = vi.fn(async () => {}); return { send, e: { ...env, ALERT_EMAIL: { send } } as any }; };
  it("answers a request whose phrase now has a verified pair, emails once only when asked", async () => {
    const w = await makeAccount({ email: "a@example.org" });
    await ask(PHONE_A, "Good night everyone", { account: w.cookie }, { email: true });
    await ask(PHONE_B, "Good night everyone");
    await ask(PHONE_A, "Still waiting line");
    const { send, e } = mailer();
    expect(await answerSayRequests(e, NOW)).toEqual({ answered: 0, emailed: 0 });
    await verified("Good night everyone", "Zan na hoih ve");
    expect(await answerSayRequests(e, NOW)).toEqual({ answered: 2, emailed: 1 });
    expect(send).toHaveBeenCalledTimes(1);
    const m = (send.mock.calls[0] as any)[0];
    expect(m.to).toBe("a@example.org");
    expect(m.text).toContain("Good night everyone");
    expect(m.text).toContain("Zan na hoih ve");
    expect(m.text).toContain("https://paite.lamkalabs.com/say#mine");
    expect(await answerSayRequests(e, NOW)).toEqual({ answered: 0, emailed: 0 });
    expect(send).toHaveBeenCalledTimes(1);
    const open = await env.DB.prepare("SELECT english FROM say_requests WHERE answered_at IS NULL").all<any>();
    expect(open.results.map((r) => r.english)).toEqual(["Still waiting line"]);
    expect((await env.DB.prepare("SELECT sentence_id FROM say_requests WHERE answered_at IS NOT NULL").first<any>())!.sentence_id).toBeGreaterThan(0);
  });
  it("an unreviewed or undone pair does not answer", async () => {
    await ask(PHONE_A, "Pending line here");
    await ask(PHONE_A, "Undone line here");
    await verified("Pending line here", "x", "accept", false, "open");
    await verified("Undone line here", "y", "accept", true);
    expect((await answerSayRequests(env, NOW)).answered).toBe(0);
  });
  it("at most 50 per run", async () => {
    const stmts = [];
    for (let i = 0; i < 60; i++) stmts.push(env.DB.prepare("INSERT INTO say_requests (english_key, english, phone_id, created_at) VALUES (?1, ?1, ?2, ?3)").bind("line " + i, "ph" + i, NOW));
    await env.DB.batch(stmts);
    for (let i = 0; i < 60; i++) await verified("line " + i, "paite " + i);
    expect((await answerSayRequests(env, NOW)).answered).toBe(50);
    expect((await answerSayRequests(env, NOW)).answered).toBe(10);
  });
});

describe("/api/say/mine", () => {
  it("own requests only, by phone and by account, marks answered ones seen", async () => {
    const w = await makeAccount({ email: "a@example.org" });
    await ask(PHONE_A, "Mine on phone");
    await ask(PHONE_B, "Somebody else's", { account: w.cookie });
    await ask(PHONE_B, "Hidden from A");
    await verified("Mine on phone", "Kei ta");
    await answerSayRequests(env, NOW);
    const r1 = await call("/api/say/mine", { session: await session(PHONE_A) });
    const j1 = (await r1.json()) as any;
    expect(j1.requests.map((x: any) => x.english)).toEqual(["Mine on phone"]);
    expect(j1.requests[0]).toMatchObject({ status: "answered", paite: "Kei ta", new: true });
    const j2 = (await (await call("/api/say/mine", { session: await session(PHONE_A) })).json()) as any;
    expect(j2.requests[0].new).toBe(false);
    const j3 = (await (await call("/api/say/mine", { account: w.cookie })).json()) as any;
    expect(j3.requests.map((x: any) => x.english)).toEqual(["Somebody else's"]);
    expect(j3.requests[0].status).toBe("waiting");
    expect((await call("/api/say/mine")).status).toBe(401);
  });
});

describe("packs", () => {
  it("six packs; seeding inserts missing wants once, never duplicates", async () => {
    expect(PACKS).toHaveLength(6);
    const total = PACKS.flatMap((p) => p.phrases).length;
    expect(await seedPacks(env)).toBe(total);
    expect(await seedPacks(env)).toBe(0);
    expect((await env.DB.prepare("SELECT count(*) n FROM chat_wants").first<{ n: number }>())!.n).toBe(total);
  });
  it("/api/say/packs shows verified Paite and null where none", async () => {
    await verified("I miss you.", "Kei nang ka ngaihdam");
    const j = (await (await call("/api/say/packs")).json()) as any;
    const p = j.packs.find((x: any) => x.id === "missing-home").phrases;
    expect(p[0].paite).toBe("Kei nang ka ngaihdam");
    expect(p[1].paite).toBeNull();
  });
  it("/api/say/wants splits answered and waiting (vetted only)", async () => {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO chat_wants (english, english_key, ask_count, vetted) VALUES ('Open line.', 'open line.', 3, 1)"),
      env.DB.prepare("INSERT INTO chat_wants (english, english_key, ask_count, vetted) VALUES ('Unvetted line.', 'unvetted line.', 9, 0)"),
      env.DB.prepare("INSERT INTO chat_wants (english, english_key, ask_count, vetted) VALUES ('Done line.', 'done line.', 2, 1)"),
    ]);
    await verified("Done line.", "Paite done");
    const j = (await (await call("/api/say/wants")).json()) as any;
    expect(j.waiting).toEqual([{ english: "Open line.", count: 3 }]);
    expect(j.answered).toEqual([{ english: "Done line.", paite: "Paite done", count: 2 }]);
  });
});

describe("page and links", () => {
  it("/say renders with dtop and the three font preloads, and is worker-first", async () => {
    const r = await call("/say");
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain(dtop("say"));
    expect(html).toContain('src="/say.js"');
    expect(html).toContain("/fonts/inter-latin.woff2");
    expect(wrangler).toContain('"/say"');
  });
  it("dtop carries the link in both menus", () => {
    const h = dtop("");
    expect(/<div class="dtop-pop">[^]*?<\/div>/.exec(h)![0]).toContain('href="/say"');
    expect(/<nav class="dtop-sheet"[^]*?<\/nav>/.exec(h)![0]).toContain('href="/say"');
  });
  it("/dictionary with no result links to /say", async () => {
    const html = await (await call("/dictionary?q=zzqxjv")).text();
    expect(html).toContain('href="/say?q=zzqxjv"');
    expect(dictJs).toContain("/say?q=");
  });
});
