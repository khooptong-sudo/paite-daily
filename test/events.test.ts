import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import wrangler from "../wrangler.jsonc?raw";
import { dtop } from "../src/dtop";
import { binds, COUNT_SQL, GROUP_SQL, refreshRunning, stateLine, dates } from "../src/events";
import { addSentences, call, fakeDeps, makeAccount, NOW } from "./helpers";

const DAY = 86_400_000;
const OWNER = "owner@example.org";
const H = { "X-Admin": "1", Origin: "https://paite.lamkalabs.com" };
afterEach(() => vi.restoreAllMocks());

let n = 0;
const ev = async (o: Record<string, unknown> = {}) => {
  const c = { slug: `ev-${++n}`, title: `Event ${n}`, kind: "sentences", intro: "Hello there. Second line.", starts_at: NOW - 2 * DAY, ends_at: NOW + 3 * DAY, goal: 10, say_pack: null, status: "published", ...o };
  const r = await env.DB.prepare("INSERT INTO campaigns (slug, title, kind, intro, starts_at, ends_at, goal, say_pack, status, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0, 0) RETURNING id")
    .bind(c.slug, c.title, c.kind, c.intro, c.starts_at, c.ends_at, c.goal, c.say_pack, c.status).first<{ id: number }>();
  return { ...c, id: r!.id };
};
const sql = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
let k = 0;
const sentence = async (writer: number, answeredAt: number, reviewedAt: number) => {
  const [sid] = await addSentences(`Line ${++k}`);
  const a = await env.DB.prepare("INSERT INTO answers (sentence_id, phone_id, paite, register, status, writer_id, created_at) VALUES (?1, 'p', 'x', 'both', 'accepted', ?2, ?3) RETURNING id").bind(sid, writer, sql(answeredAt)).first<{ id: number }>();
  await env.DB.prepare("INSERT INTO reviews (sentence_id, reviewer_email, decision, accepted_answer_id, final_paite, created_at) VALUES (?1, 'r', 'accept', ?2, 'x', ?3)").bind(sid, a!.id, sql(reviewedAt)).run();
};
const word = (writer: number, at: number, status = "approved") => env.DB.prepare("INSERT INTO word_submissions (paite, english, phone_id, status, decided_at, writer_id) VALUES ('a', 'b', 'p', ?1, ?2, ?3)").bind(status, sql(at), writer).run();
const piece = async (writer: number, campaign: number | null, status = "published", at = NOW) =>
  (await env.DB.prepare("INSERT INTO writings (writer_id, kind, title, body, lang, status, slug, created_at, updated_at, published_at, campaign_id) VALUES (?1, 'story', 'A story', 'b', 'pck', ?2, ?3, ?4, ?4, ?4, ?5) RETURNING id").bind(writer, status, `s-${++k}`, at, campaign).first<{ id: number }>())!.id;
const grp = async (writer: number, joined: number, left: number | null = null) => {
  const g = (await env.DB.prepare("INSERT INTO groups (name, code, leader_id, created_at) VALUES ('Family', ?1, ?2, 0) RETURNING id").bind(`C${++k}`, writer).first<{ id: number }>())!.id;
  await env.DB.prepare("INSERT INTO group_members (group_id, writer_id, joined_at, left_at) VALUES (?1, ?2, ?3, ?4)").bind(g, writer, joined, left).run();
  return g;
};
const get = (path: string, cookie?: string) => call(path, cookie ? { headers: { Cookie: cookie } } : {});
const refresh = (now = NOW) => refreshRunning(env, now);
const counts = (id: number) => env.DB.prepare("SELECT total, pack_done FROM campaign_counts WHERE campaign_id = ?1").bind(id).first<{ total: number; pack_done: number | null }>();

describe("events: data and buckets", () => {
  it("seeds exist with the planned dates", async () => {
    const m = (env as any).TEST_MIGRATIONS.find((x: any) => x.name === "0078_campaigns.sql");
    for (const q of m.queries.filter((q: string) => q.includes("INSERT INTO campaigns"))) await env.DB.prepare(q).run();
    const rows = (await env.DB.prepare("SELECT slug, kind, goal, say_pack, status, starts_at, ends_at FROM campaigns ORDER BY id").all<any>()).results;
    expect(rows.map((r) => [r.slug, r.kind, r.goal, r.say_pack, r.status])).toEqual([["christmas-words-week", "sentences", 200, "christmas", "published"], ["paite-story-contest", "writing", 50, null, "published"]]);
    expect(dates(rows[0].starts_at, rows[0].ends_at)).toBe("18\u201325 December");
    expect(dates(rows[1].starts_at, rows[1].ends_at)).toBe("1\u201331 January");
  });

  it("/events lists now, coming up and past by the clock; drafts stay out", async () => {
    await ev({ title: "Running one" }); await ev({ title: "Later one", starts_at: NOW + 5 * DAY, ends_at: NOW + 9 * DAY }); await ev({ title: "Old one", starts_at: NOW - 9 * DAY, ends_at: NOW - 5 * DAY }); await ev({ title: "Hidden draft", status: "draft" });
    const html = await (await get("/events")).text();
    const at = (s: string) => html.indexOf(s);
    expect(at("<h2>Now</h2>")).toBeLessThan(at("Running one"));
    expect(at("Running one")).toBeLessThan(at("<h2>Coming up</h2>"));
    expect(at("<h2>Coming up</h2>")).toBeLessThan(at("Later one"));
    expect(at("Later one")).toBeLessThan(at("<h2>Past</h2>"));
    expect(at("<h2>Past</h2>")).toBeLessThan(at("Old one"));
    expect(html).not.toContain("Hidden draft");
    expect(stateLine({ starts_at: NOW + 10 * DAY - 1000, ends_at: NOW + 12 * DAY }, NOW)).toBe("Starts in 10 days");
    expect(stateLine({ starts_at: NOW - DAY, ends_at: NOW + 3 * DAY - 1000 }, NOW)).toBe("On now: 3 days left");
    expect(stateLine({ starts_at: NOW - 3 * DAY, ends_at: NOW - DAY }, NOW)).toBe("Ended");
  });
});

describe("events: counts", () => {
  it("counts each kind only inside the dates, and stores it", async () => {
    const a = await makeAccount({ name: "Aa" });
    const s = await ev({ kind: "sentences" });
    await sentence(a.id, NOW - DAY, NOW - DAY); await sentence(a.id, NOW - 5 * DAY, NOW - 5 * DAY); await sentence(a.id, NOW - DAY, NOW + 4 * DAY);
    const w = await ev({ kind: "words" });
    await word(a.id, NOW - DAY); await word(a.id, NOW - 9 * DAY); await word(a.id, NOW - DAY, "pending");
    const t = await ev({ kind: "writing" });
    await piece(a.id, t.id); await piece(a.id, t.id, "pending"); await piece(a.id, null);
    expect(await refresh()).toBe(3);
    expect((await counts(s.id))!.total).toBe(1);
    expect((await counts(w.id))!.total).toBe(1);
    expect((await counts(t.id))!.total).toBe(1);
  });

  it("pack line counts verified lines of the say pack", async () => {
    const c = await ev({ say_pack: "christmas" });
    await env.DB.prepare("INSERT INTO sentences (english, english_key, status) VALUES ('Merry Christmas.', 'merry christmas', 'verified')").run().catch(() => addSentences("Merry Christmas."));
    await env.DB.prepare("UPDATE sentences SET status = 'verified' WHERE english = 'Merry Christmas.'").run();
    await refresh();
    expect((await counts(c.id))!.pack_done).toBe(1);
    expect(await (await get(`/events/${c.slug}`)).text()).toContain("1 of 7 Christmas lines are now verified.");
  });

  it("group counts follow membership: only while a member, only in the dates", async () => {
    const a = await makeAccount({ name: "Aa" }), b = await makeAccount({ name: "Bb" });
    const c = await ev({ kind: "sentences" });
    const g1 = await grp(a.id, NOW - 10 * DAY), g2 = await grp(b.id, NOW - 10 * DAY, NOW - DAY);
    await sentence(a.id, NOW - DAY, NOW - DAY); await sentence(b.id, NOW - 12 * 3600_000, NOW - 12 * 3600_000); // b: after leaving
    await refresh();
    const rows = (await env.DB.prepare("SELECT group_id, total FROM campaign_group_counts WHERE campaign_id = ?1").bind(c.id).all<any>()).results;
    expect(rows).toEqual([{ group_id: g1, total: 1 }]);
    expect(g2).toBeGreaterThan(0);
    const html = await (await get(`/events/${c.slug}`, a.cookie)).text();
    expect(html).toContain("Your groups");
    expect(html).toContain("1 verified sentences in this event");
    expect(await (await get(`/events/${c.slug}`)).text()).not.toContain("Your groups");
  });

  it("the cron refreshes only running or just-ended events", async () => {
    const run = await ev(), ended = await ev({ starts_at: NOW - 5 * DAY, ends_at: NOW - 3600_000 }), old = await ev({ starts_at: NOW - 9 * DAY, ends_at: NOW - 3 * DAY }), soon = await ev({ starts_at: NOW + DAY, ends_at: NOW + 2 * DAY }), draft = await ev({ status: "draft" });
    expect(await refresh()).toBe(2);
    expect(await counts(run.id)).not.toBeNull(); expect(await counts(ended.id)).not.toBeNull();
    for (const x of [old, soon, draft]) expect(await counts(x.id)).toBeNull();
  });

  it("page views run no count queries", async () => {
    const c = await ev();
    await refresh();
    const seen: string[] = [];
    const orig = env.DB.prepare.bind(env.DB);
    vi.spyOn(env.DB, "prepare").mockImplementation((q: string) => { seen.push(q); return orig(q); });
    expect((await get(`/events/${c.slug}`)).status).toBe(200);
    expect((await get("/events")).status).toBe(200);
    expect((await get("/")).status).toBe(200);
    expect(seen.length).toBeGreaterThan(0);
    for (const q of seen) expect(q).not.toMatch(/count\(\*\)|FROM (reviews|answers|word_submissions|nw_proposals)\b/i);
  });

  it("count queries use indexes", async () => {
    for (const q of [...Object.values(COUNT_SQL), ...Object.values(GROUP_SQL)].flat()) {
      const plan = (await env.DB.prepare(`EXPLAIN QUERY PLAN ${q}`).bind(...binds(q, [1, NOW - DAY, NOW])).all<{ detail: string }>()).results.map((r) => r.detail).join("\n");
      expect(plan).not.toMatch(/SCAN (answers|reviews|word_submissions|nw_proposals|writings|recordings)\b/);
      expect(plan).toMatch(/USING (COVERING )?INDEX/);
    }
  });
});

describe("events: writing entry", () => {
  const post = (path: string, body: unknown, cookie: string) => call(path, { method: "POST", headers: { Cookie: cookie, "CF-Connecting-IP": "1.1.1.1" }, body: JSON.stringify(body), account: false });
  const save = (cookie: string, o: Record<string, unknown> = {}) => post("/write/api/piece/save", { kind: "story", title: "Mine", body: "text", lang: "pck", ...o }, cookie);

  it("offers the checkbox only while a writing event runs, and saves campaign_id", async () => {
    const a = await makeAccount({ name: "Aa" });
    expect(((await (await get("/write/api/events", a.cookie)).json()) as any).events).toEqual([]);
    const c = await ev({ kind: "writing" }), other = await ev({ kind: "sentences" });
    expect(((await (await get("/write/api/events", a.cookie)).json()) as any).events).toEqual([{ id: c.id, slug: c.slug, title: c.title }]);
    expect((await save(a.cookie, { campaignId: other.id })).status).toBe(400);
    const id = ((await (await save(a.cookie, { campaignId: c.id })).json()) as any).id;
    expect((await env.DB.prepare("SELECT campaign_id FROM writings WHERE id = ?1").bind(id).first<any>())!.campaign_id).toBe(c.id);
    expect(((await (await get(`/write/api/piece?id=${id}`, a.cookie)).json()) as any).piece.campaignId).toBe(c.id);
    await save(a.cookie, { id, title: "Edited" }); // absent: unchanged
    expect((await env.DB.prepare("SELECT campaign_id FROM writings WHERE id = ?1").bind(id).first<any>())!.campaign_id).toBe(c.id);
    await save(a.cookie, { id, campaignId: null });
    expect((await env.DB.prepare("SELECT campaign_id FROM writings WHERE id = ?1").bind(id).first<any>())!.campaign_id).toBeNull();
    await env.DB.prepare("UPDATE campaigns SET ends_at = ?1").bind(NOW - 1).run();
    expect((await save(a.cookie, { campaignId: c.id })).status).toBe(400);
  });

  it("editors see the event name in their lane", async () => {
    const a = await makeAccount({ name: "Aa", email: "a@example.org" });
    const c = await ev({ kind: "writing", title: "Story contest" });
    await piece(a.id, c.id, "pending");
    const r = await call("/review/api/writings/queue", {}, fakeDeps({ verifyReviewer: async () => "rev@example.org" }));
    expect(((await r.json()) as any).queue[0].event).toBe("Story contest");
  });

  it("lists published entries with Highlighted first, owner-only highlight", async () => {
    const a = await makeAccount({ name: "Aa" });
    const c = await ev({ kind: "writing" });
    const p1 = await piece(a.id, c.id, "published", NOW - 2000), p2 = await piece(a.id, c.id, "published", NOW - 1000);
    await piece(a.id, c.id, "pending");
    const token = "a".repeat(63) + "1";
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)))].map((b) => b.toString(16).padStart(2, "0")).join("");
    await env.DB.prepare("INSERT INTO admin_links (token_hash, email, expires_at) VALUES (?1, ?2, ?3)").bind(hash, OWNER, NOW + 60_000).run();
    const cookie = (await call("/admin/api/password/set", { method: "POST", headers: H, body: JSON.stringify({ token, password: "correct horse" }) })).headers.get("Set-Cookie")!.split(";")[0];
    const hl = (who: string | null, on = true) => call("/admin/api/events/highlight", { method: "POST", headers: { ...H, ...(who ? { Cookie: who } : {}) }, body: JSON.stringify({ campaignId: c.id, writingId: p1, on }) });
    expect((await hl(null)).status).toBe(401);
    await env.DB.prepare("INSERT OR IGNORE INTO admins (email, added_by, added_at) VALUES ('adm@example.org', 'x', 0)").run().catch(() => {});
    expect((await hl(cookie)).status).toBe(200);
    const html = await (await get(`/events/${c.slug}`)).text();
    expect(html.match(/data-wid="(\d+)"/g)).toEqual([`data-wid="${p1}"`, `data-wid="${p2}"`]);
    expect(html.match(/Highlighted/g)).toHaveLength(1);
    expect((await hl(cookie, false)).status).toBe(200);
    expect(await (await get(`/events/${c.slug}`)).text()).not.toContain("Highlighted");
  });
});

describe("events: pages and admin", () => {
  it("renders /events and /events/<slug> worker-first with dtop and preloads; 404 for draft or unknown", async () => {
    const c = await ev({ kind: "sentences", say_pack: "christmas", title: "Christmas words week" }), d = await ev({ status: "draft" });
    const page = await get("/events");
    expect(page.status).toBe(200);
    const html = await (await get(`/events/${c.slug}`)).text();
    expect(html).toContain(dtop("events"));
    expect(html).toContain("<h1>Christmas words week</h1>");
    expect(html).toContain('href="/say#christmas">Translate Christmas sentences');
    expect(html).toContain('href="/record/">Record');
    expect(html).toContain('id="ev-share"');
    for (const f of ["youngserif-latin", "instrumentserif-italic-latin", "inter-latin"]) expect(html).toContain(`<link rel="preload" href="/fonts/${f}.woff2" as="font" type="font/woff2" crossorigin>`);
    expect((await get(`/events/${d.slug}`)).status).toBe(404);
    expect((await get("/events/nothing-here")).status).toBe(404);
    expect(wrangler).toContain('"/events","/events/*"');
    expect(await (await get("/sitemap-pages.xml")).text()).toContain("/events");
    expect(/<div class="dtop-pop">[^]*?<\/div>/.exec(dtop(""))![0]).toContain('href="/events"');
  });

  it("buttons by kind", async () => {
    const w = await ev({ kind: "writing" }), x = await ev({ kind: "words" });
    expect(await (await get(`/events/${w.slug}`)).text()).toContain('href="/write">Write your story');
    expect(await (await get(`/events/${x.slug}`)).text()).toContain('href="/new-words">Propose a word');
  });

  it("the home page, /learn and /groups show a line only while an event runs", async () => {
    expect(await (await get("/")).text()).not.toMatch(/On now:/);
    const c = await ev({ title: "Running one" });
    const home = await (await get("/")).text();
    expect(home).toContain(`<a href="/events/${c.slug}">On now: Running one</a>`);
    expect(await (await get("/learn")).text()).toContain("On now: Running one");
    expect(await (await get("/groups")).text()).toContain("On now: Running one");
    await env.DB.prepare("UPDATE campaigns SET ends_at = ?1").bind(NOW - 1).run();
    expect(await (await get("/learn")).text()).not.toContain("On now:");
  });

  it("admin CRUD is owner-only and validated", async () => {
    const token = "a".repeat(63) + "1", token2 = "a".repeat(63) + "2";
    const sign = async (email: string, t: string) => {
      const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)))].map((b) => b.toString(16).padStart(2, "0")).join("");
      await env.DB.prepare("INSERT INTO admin_links (token_hash, email, expires_at) VALUES (?1, ?2, ?3)").bind(hash, email, NOW + 60_000).run();
      return (await call("/admin/api/password/set", { method: "POST", headers: H, body: JSON.stringify({ token: t, password: "correct horse" }) })).headers.get("Set-Cookie")!.split(";")[0];
    };
    const owner = await sign(OWNER, token);
    await call("/admin/api/admins/add", { method: "POST", headers: { ...H, Cookie: owner }, body: JSON.stringify({ email: "helper@example.org" }) });
    const helper = await sign("helper@example.org", token2);
    const save = (cookie: string, o: Record<string, unknown>) => call("/admin/api/events/save", { method: "POST", headers: { ...H, Cookie: cookie }, body: JSON.stringify({ slug: "my-event", title: "My event", kind: "sentences", intro: "x", startsAt: NOW, endsAt: NOW + DAY, goal: 5, status: "draft", ...o }) });
    expect((await call("/admin/api/events")).status).toBe(401);
    expect((await call("/admin/api/events", { headers: { Cookie: helper } })).status).toBe(403);
    expect((await save(helper, {})).status).toBe(403);
    for (const bad of [{ slug: "A" }, { slug: "ab" }, { title: "ab" }, { kind: "x" }, { endsAt: NOW }, { goal: 0 }, { intro: "x".repeat(601) }, { sayPack: "nope" }, { status: "live" }, { kind: "words", sayPack: "christmas" }]) expect((await save(owner, bad)).status).toBe(400);
    const ok = await save(owner, { sayPack: "christmas" });
    expect(ok.status).toBe(200);
    const id = ((await ok.json()) as any).id;
    expect((await save(owner, {})).status).toBe(409);
    expect((await save(owner, { id, title: "Renamed", status: "published" })).status).toBe(200);
    const list = ((await (await call("/admin/api/events", { headers: { Cookie: owner } })).json()) as any).events;
    expect(list[0]).toMatchObject({ id, title: "Renamed", status: "published", say_pack: null });
  });
});
