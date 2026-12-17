import { env } from "cloudflare:test";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import wrangler from "../wrangler.jsonc?raw";
import exportSrc from "../src/export.ts?raw";
import { binds } from "../src/events";
import { ALL, buildReport, hours, reportSheets, runStateReport, SQL, YEAR, type Report } from "../src/stateofpaite";
import { addSentences, call, NOW } from "./helpers";

const OWNER = "owner@example.org";
const H = { "X-Admin": "1", Origin: "https://paite.lamkalabs.com" };
const sql = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
const T26 = Date.UTC(2026, 5, 1), T25 = Date.UTC(2025, 5, 1), JAN1 = Date.UTC(2027, 0, 1, 3);

beforeEach(async () => {
  await env.DB.batch(["state_reports", "books", "word_links"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
});
afterEach(() => vi.restoreAllMocks());

const report = async (year = 2026) => JSON.parse((await env.DB.prepare("SELECT data FROM state_reports WHERE year = ?1").bind(year).first<{ data: string }>())!.data) as Report;
const get = (path: string, cookie?: string) => call(path, { account: false, headers: cookie ? { Cookie: cookie } : {} });
let k = 0;

/** A sentence with an accepted answer (writer or phone) and a review at `at`. */
async function checked(at: number, o: { writer?: number | null; phone?: string; place?: string; decision?: string; undone?: boolean } = {}) {
  const [sid] = await addSentences(`Line ${++k}`);
  const a = await env.DB.prepare("INSERT INTO answers (sentence_id, phone_id, paite, register, status, writer_id, place, created_at) VALUES (?1, ?2, 'x', 'both', 'accepted', ?3, ?4, ?5) RETURNING id").bind(sid, o.phone ?? "p", o.writer ?? null, o.place ?? null, sql(at)).first<{ id: number }>();
  const r = await env.DB.prepare("INSERT INTO reviews (sentence_id, reviewer_email, decision, accepted_answer_id, final_paite, created_at, undone_at) VALUES (?1, ?2, ?3, ?4, 'x', ?5, ?6) RETURNING id").bind(sid, `rev${k % 2}@example.org`, o.decision ?? "accept", a!.id, sql(at), o.undone ? sql(at) : null).first<{ id: number }>();
  return { sid: sid!, review: r!.id };
}
const oral = (at: number, o: { status?: string; village?: string | null; clan?: string | null; ms?: number; writer?: number } = {}) =>
  env.DB.prepare("INSERT INTO oral_recordings (writer_id, interviewer, speaker_name, clan, village, recorded_at, consent_choice, status, duration_ms, reviewed_at, created_at) VALUES (?1, 'Zed Quill', 'Zed Quill', ?2, ?3, ?4, 'open', ?5, ?6, ?4, ?4)")
    .bind(o.writer ?? 11, o.clan ?? null, o.village ?? null, at, o.status ?? "accepted", o.ms ?? 3000).run();

async function seed() {
  await env.DB.prepare("INSERT INTO writers (id, email, name, slug, created_at) VALUES (11, 'z@example.org', 'Zed Quill', 'zed-quill', ?1)").bind(NOW).run();
  // sentences: 2 count in 2026 (a third was undone, a fourth rejected), 1 in 2025
  const a = await checked(T26, { writer: 11, place: "Lamka" });
  await checked(T26, { writer: 12, place: "Lamka" });
  await checked(T26, { writer: 14, undone: true });
  await checked(T26, { writer: 15, decision: "reject" });
  await checked(T25, { phone: "old-phone", place: "Lamka" });
  await checked(T25, { writer: 11, place: "Tedim" });
  await checked(T25, { writer: 11, place: "Tedim" });
  // words
  for (const [p, e, h, at] of [["a1", "one", 0, T26], ["a2", "two", 0, T26], ["a3", "three", 1, T26], ["a4", "four", 0, T25]] as const)
    await env.DB.prepare("INSERT INTO glossary (paite, english, answer_id, sentence_id, hidden, created_at) VALUES (?1, ?2, 1, 1, ?3, ?4)").bind(p, e, h, sql(at)).run();
  for (const [st, at, w] of [["approved", T26, 12], ["pending", T26, 16], ["rejected", T26, 17]] as const)
    await env.DB.prepare("INSERT INTO word_submissions (paite, english, phone_id, status, decided_at, writer_id) VALUES ('w', 'w', 'p', ?1, ?2, ?3)").bind(st, sql(at), w).run();
  await env.DB.prepare("INSERT INTO word_links (paite, other, kind, phone_id, status, decided_at, writer_id) VALUES ('a', 'b', 'same', 'p', 'approved', ?1, 11)").bind(sql(T25)).run();
  // recordings: accepted 2026 (2 s), pending 2026, accepted 2025 (4 s); a phone-only speaker; a word recording (1 s)
  const ins = (st: string, ms: number, at: number, w: number | null, phone: string) =>
    env.DB.prepare("INSERT INTO recordings (review_id, sentence_id, paite, phone_id, r2_key, mime, bytes, duration_ms, consent, status, reviewed_at, writer_id) VALUES (?1, ?2, 'x', ?3, ?4, 'audio/webm', 1, ?5, 'ok', ?6, ?7, ?8)").bind(a.review, a.sid, phone, `r-${++k}`, ms, st, sql(at), w).run();
  await ins("accepted", 2000, T26, null, "voice-phone"); await ins("pending", 9000, T26, 20, "q1"); await ins("accepted", 4000, T25, 21, "q2");
  await env.DB.prepare("INSERT INTO word_recordings (slug, word, phone_id, r2_key, mime, bytes, duration_ms, consent, status, reviewed_at, writer_id) VALUES ('s', 'w', 'q', 'wr-1', 'audio/webm', 1, 1000, 'ok', 'accepted', ?1, 11)").bind(sql(T26)).run();
  // oral: 3 accepted in 2026 (3 s each; village given in lower case), 1 pending, 1 accepted in 2025
  for (let i = 0; i < 3; i++) await oral(T26, { village: i ? "lamka" : "Lamka", clan: "Thangngeo" });
  await oral(T26, { village: "Tedim", clan: "Guite" }); await oral(T26, { village: "Tedim", clan: "Guite" });
  await oral(T26, { status: "pending", village: "Kalay", clan: "Zou" }); await oral(T25, { village: "Aizawl", clan: "Zou" });
  // writing
  const w = (st: string, at: number) => env.DB.prepare("INSERT INTO writings (writer_id, kind, title, body, lang, status, created_at, updated_at, published_at) VALUES (11, 'story', 'S', 'b', 'pck', ?1, ?2, ?2, ?2)").bind(st, at).run();
  await w("published", T26); await w("published", T25); await w("pending", T26);
  await env.DB.prepare("INSERT INTO books (title, author, language, r2_key, size, pages, page_w, page_h, readable, status, added_by, created_at, updated_at) VALUES ('B', 'Au', 'pck', 'k', 1, 1, 1, 1, 1, 'ready', 'x', ?1, ?1)").bind(T26).run();
  await env.DB.prepare("INSERT INTO songs (slug, title, rights_holder, rights_evidence, open_data, status, added_by, created_at, updated_at, published_at) VALUES ('s1', 'S', 'H', 'x', 1, 'published', 'x', ?1, ?1, ?1)").bind(T26).run();
  await env.DB.prepare("INSERT INTO proverbs (paite, english, entered_from, status, created_at) VALUES ('p1', 'e1', 'pai2en', 'live', ?1), ('p2', 'e2', 'pai2en', 'hidden', ?1)").bind(sql(T26)).run();
  await env.WIKI.prepare("INSERT INTO kb_entities (type, name, slug, status, created_by, published_at, created_at, updated_at) VALUES ('place', 'Lamka', 'lamka', 'published', 'x', ?1, ?1, ?1), ('clan', 'Old', 'old', 'published', 'x', ?2, ?2, ?2), ('clan', 'Draft', 'draft', 'draft', 'x', ?1, ?1, ?1)").bind(T26, T25).run();
}

describe("state of paite: the counts", () => {
  it("counts only what the site's definitions say, this year and all time", async () => {
    await seed();
    expect(await buildReport(env, 2026, NOW)).toBe(true);
    const r = await report();
    expect(r.sentences).toEqual({ y: 2, a: 5 }); // accepted, not undone, not rejected
    expect(r.glossary).toEqual({ y: 2, a: 3 }); // hidden left out
    expect(r.wordSubs).toEqual({ y: 1, a: 1 }); // approved only
    expect(r.wordLinks).toEqual({ y: 0, a: 1 });
    expect(r.words).toEqual({ y: 3, a: r.dict + 3 + 1 + 1 });
    expect(r.recordings).toEqual({ y: 1, a: 2 }); // pending left out
    expect(r.wordRecordings).toEqual({ y: 1, a: 1 });
    expect(r.oral).toEqual({ y: 5, a: 6 }); // approved ('accepted') only
    expect(r.voices).toEqual({ y: 7, a: 9 });
    expect(r.hours).toEqual({ y: 2000 + 1000 + 15000, a: 2000 + 4000 + 1000 + 18000 });
    expect(r.writings).toEqual({ y: 1, a: 2 });
    expect(r.books).toEqual({ y: 1, a: 1 });
    expect(r.songs).toEqual({ y: 1, a: 1 });
    expect(r.proverbs).toEqual({ y: 1, a: 1 });
    expect(r.wiki).toEqual({ y: 1, a: 2 }); // published only
  });

  it("speakers and contributors are distinct accounts, or phones when there is no account", async () => {
    await seed();
    await buildReport(env, 2026, NOW);
    const r = await report();
    // 2026 speakers: phone voice-phone, writer 11 (word recording and oral). All time adds writer 21.
    expect(r.speakers).toEqual({ y: 2, a: 3 });
    // 2026 contributors: writers 11 and 12, plus the phone-only voice. 14 (undone), 15 (rejected), 16 (pending) and 17 (rejected) are not counted.
    expect(r.contributors.y).toBe(3);
    expect(r.contributors.a).toBeGreaterThan(r.contributors.y);
  });

  it("villages and clans list only names with at least 3 items, names tidied, counts only", async () => {
    await seed();
    await buildReport(env, 2026, NOW);
    const r = await report();
    // Lamka: 3 verified answers (2 in 2026, 1 in 2025) + 3 oral = 6; Tedim: 2 answers + 2 oral = 4; Aizawl and Kalay under 3
    expect(r.villageList).toEqual([{ name: "Lamka", n: 6 }, { name: "Tedim", n: 4 }]);
    expect(r.villageMore).toBe(0);
    expect(r.villages.a).toBe(3); // Lamka, Tedim, Aizawl
    expect(r.clanList).toEqual([{ name: "Thangngeo", n: 3 }]);
    expect(Object.keys(r).sort()).not.toContain("names");
  });

  it("the stored JSON holds no person's name", async () => {
    await seed();
    await buildReport(env, 2026, NOW);
    const raw = (await env.DB.prepare("SELECT data FROM state_reports WHERE year = 2026").first<{ data: string }>())!.data;
    expect(raw).not.toMatch(/Zed|Quill|example\.org/);
  });

  it("no count is a correlated subquery, and the year's queries bind only what they name", async () => {
    for (const c of [YEAR, ALL]) for (const [name, q] of Object.entries(SQL(c))) {
      const plan = (await env.DB.prepare(`EXPLAIN QUERY PLAN ${q}`).bind(...binds(q, [0, 1, 2, 3])).all<{ detail: string }>()).results.map((r) => r.detail).join("\n");
      expect(plan, name).not.toMatch(/CORRELATED/i);
    }
  });

  it("a published year is never rebuilt", async () => {
    await buildReport(env, 2026, NOW);
    await env.DB.prepare("UPDATE state_reports SET status = 'published', published_at = ?1, data = '{\"year\":2026,\"kept\":1}'").bind(NOW).run();
    expect(await buildReport(env, 2026, NOW + 1)).toBe(false);
    expect((await report() as any).kept).toBe(1);
  });
});

describe("state of paite: the nightly job", () => {
  it("builds the current year's draft, and runs from the nightly job", async () => {
    expect(await runStateReport(env, NOW)).toEqual({ draft: 2027, published: null });
    expect((await env.DB.prepare("SELECT status FROM state_reports WHERE year = 2027").first<{ status: string }>())!.status).toBe("draft");
    expect(exportSrc).toContain('logged(env, "state_report", () => runStateReport(env, now))');
  });

  it("on 1 January builds the year just ended once more and publishes it, then never rebuilds it", async () => {
    await seed();
    expect(await runStateReport(env, JAN1)).toEqual({ draft: 2027, published: 2026 });
    const row = await env.DB.prepare("SELECT status, published_at FROM state_reports WHERE year = 2026").first<{ status: string; published_at: number }>();
    expect(row).toEqual({ status: "published", published_at: JAN1 });
    expect((await report()).sentences.y).toBe(2);
    await checked(T26, { writer: 30 });
    await runStateReport(env, JAN1 + 86_400_000 * 40);
    expect((await report()).sentences.y).toBe(2);
    // another day in January does not publish anything
    await env.DB.prepare("INSERT INTO state_reports (year, data, built_at) VALUES (2025, '{}', 0)").run();
    expect((await runStateReport(env, NOW)).published).toBeNull();
  });
});

describe("state of paite: pages", () => {
  const sign = async (email: string, t: string) => {
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)))].map((b) => b.toString(16).padStart(2, "0")).join("");
    await env.DB.prepare("INSERT INTO admin_links (token_hash, email, expires_at) VALUES (?1, ?2, ?3)").bind(hash, email, NOW + 60_000).run();
    return (await call("/admin/api/password/set", { method: "POST", headers: H, body: JSON.stringify({ token: t, password: "correct horse" }) })).headers.get("Set-Cookie")!.split(";")[0]!;
  };

  it("before any year is published: the 'comes out' page, with the draft link for the owner only", async () => {
    await buildReport(env, 2026, NOW);
    const anon = await get("/state-of-paite");
    expect(anon.status).toBe(200);
    const t = await anon.text();
    expect(t).toContain("The first State of Paite report comes out on 1 January 2027.");
    expect(t).not.toContain("/state-of-paite/2026");
    const owner = await sign(OWNER, "a".repeat(63) + "2");
    expect(await (await get("/state-of-paite", owner)).text()).toContain('href="/state-of-paite/2026"');
  });

  it("draft: owner only; published: public; unknown year: 404; the index redirects to the newest published year", async () => {
    await seed();
    await buildReport(env, 2026, NOW);
    expect((await get("/state-of-paite/2026")).status).toBe(404);
    const owner = await sign(OWNER, "a".repeat(63) + "3");
    const mine = await get("/state-of-paite/2026", owner);
    expect(mine.status).toBe(200);
    expect(await mine.text()).toContain("Draft");
    expect((await get("/state-of-paite/2031", owner)).status).toBe(404);
    await env.DB.prepare("UPDATE state_reports SET status = 'published', published_at = ?1").bind(JAN1).run();
    const pub = await get("/state-of-paite/2026");
    expect(pub.status).toBe(200);
    const html = await pub.text();
    expect(html).toContain("State of Paite 2026");
    expect(html).toContain("Issued 1 January 2027");
    expect(html.match(/class="tp-wrap"/g)).toHaveLength(8);
    expect(html).toContain("Print or save as PDF");
    expect(html).toContain("Copy link");
    expect(html).toContain("/teach.css");
    const idx = await get("/state-of-paite");
    expect(idx.status).toBe(302);
    expect(idx.headers.get("location")).toBe("/state-of-paite/2026");
    expect((await get("/state-of-paite/abc")).status).toBe(404);
  });

  it("a published page view reads one row", async () => {
    await buildReport(env, 2026, NOW);
    await env.DB.prepare("UPDATE state_reports SET status = 'published', published_at = ?1").bind(JAN1).run();
    const spy = vi.spyOn(env.DB, "prepare");
    expect((await get("/state-of-paite/2026")).status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![0]).toMatch(/FROM state_reports WHERE year/);
  });

  it("sitemap lists published years only", async () => {
    await buildReport(env, 2026, NOW);
    expect(await (await get("/sitemap-pages.xml")).text()).not.toContain("/state-of-paite/");
    await env.DB.prepare("UPDATE state_reports SET status = 'published', published_at = ?1").bind(JAN1).run();
    expect(await (await get("/sitemap-pages.xml")).text()).toContain("https://paite.lamkalabs.com/state-of-paite/2026");
  });

  it("the report text: fixed English sentences, thousands separators, A4 portrait print CSS, emblem on the cover", async () => {
    await seed();
    await buildReport(env, 2026, NOW);
    const r = { ...(await report()), sentences: { y: 4812, a: 12345 } } as Report;
    const html = reportSheets(r, "Issued 1 January 2027");
    expect(html).toContain("Paite speakers checked 4,812 sentences this year.");
    expect(html).toContain("What the Paite community gave to its language in 2026, checked by Paite speakers.");
    expect(html).toContain("12,345 all time");
    expect(html).toContain("How these numbers are counted");
    expect(html).toContain('href="/contributors"');
    expect(html.match(/<li>/g)!.length).toBeGreaterThanOrEqual(5);
    expect(hours(3_600_000 * 12.4)).toBe("12");
    expect(hours(5_400_000)).toBe("1.5");
    const asset = async (f: string) => (await (env as any).ASSETS.fetch(`https://paite.lamkalabs.com/${f}`)).text() as Promise<string>;
    expect(await asset("teach.css")).toContain("@page{size:A4 portrait");
    const css = await asset("stateofpaite.css");
    expect(css).toContain("/icons/emblem-small.svg");
    expect(css).toContain("opacity:.07");
    expect(wrangler).toContain('"/state-of-paite","/state-of-paite/*"');
  });
});

describe("state of paite: admin", () => {
  const login = async (email: string, t: string) => {
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)))].map((b) => b.toString(16).padStart(2, "0")).join("");
    await env.DB.prepare("INSERT INTO admin_links (token_hash, email, expires_at) VALUES (?1, ?2, ?3)").bind(hash, email, NOW + 60_000).run();
    return (await call("/admin/api/password/set", { method: "POST", headers: H, body: JSON.stringify({ token: t, password: "correct horse" }) })).headers.get("Set-Cookie")!.split(";")[0]!;
  };
  const post = (path: string, cookie: string | null, body: unknown = { year: 2026 }, h = H) => call(`/admin/api/state-of-paite/${path}`, { method: "POST", headers: { ...h, ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });

  it("rebuild, publish and unpublish are owner only; cross-site is refused", async () => {
    const owner = await login(OWNER, "a".repeat(63) + "4");
    await call("/admin/api/admins/add", { method: "POST", headers: { ...H, Cookie: owner }, body: JSON.stringify({ email: "helper@example.org" }) });
    const helper = await login("helper@example.org", "b".repeat(63) + "5");
    expect((await post("rebuild", null)).status).toBe(401);
    expect((await post("rebuild", helper)).status).toBe(403);
    expect((await call("/admin/api/state-of-paite", { headers: { Cookie: helper } })).status).toBe(403);
    expect((await post("rebuild", owner, { year: 2026 }, { ...H, Origin: "https://evil.example" })).status).toBe(403);
    expect((await post("rebuild", owner, { year: "x" })).status).toBe(400);
    expect((await post("publish", owner)).status).toBe(409); // nothing built yet
    expect((await post("rebuild", owner)).status).toBe(200);
    expect((await post("publish", helper)).status).toBe(403);
    expect((await post("publish", owner)).status).toBe(200);
    expect((await post("rebuild", owner)).status).toBe(409); // published: unpublish first
    expect((await post("unpublish", helper)).status).toBe(403);
    expect((await post("unpublish", owner)).status).toBe(200);
    expect((await post("rebuild", owner)).status).toBe(200);
    const list = (await (await call("/admin/api/state-of-paite", { headers: { Cookie: owner } })).json()) as any;
    expect(list.reports[0]).toMatchObject({ year: 2026, status: "draft", published_at: null });
  });
});
