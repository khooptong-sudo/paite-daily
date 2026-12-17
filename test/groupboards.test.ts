import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import wrangler from "../wrangler.jsonc?raw";
import { dtop } from "../src/dtop";
import { COUNT_SQL, refreshAllBoards } from "../src/groupboards";
import { addSentences, call, fakeDeps, makeAccount, NOW } from "./helpers";

const REV = "rev@example.org";
const rev = fakeDeps({ verifyReviewer: async () => REV });
const post = (path: string, who: { cookie: string } | null, body: unknown = {}) =>
  call(path, { method: "POST", body: JSON.stringify(body), headers: who ? { Cookie: who.cookie } : {}, account: false });
const get = (path: string, who: { cookie: string }) => call(path, { headers: { Cookie: who.cookie }, account: false });
const make = async (who: { cookie: string }, name = "Family") => ((await (await post("/api/groups", who, { name })).json()) as any).id as number;
const join = async (id: number, who: { cookie: string }) => {
  const code = (await env.DB.prepare("SELECT code FROM groups WHERE id = ?1").bind(id).first<{ code: string }>())!.code;
  await post("/api/groups/join", who, { code });
};
const BEFORE = "2027-01-14 09:00:00", AFTER = "2027-01-15 09:00:00", LAST_MONTH = "2026-12-01 09:00:00";
let k = 0;
const sentence = async (writer: number, at: string, o: { undone?: boolean } = {}) => {
  const [sid] = await addSentences(`Line ${++k}`);
  const a = await env.DB.prepare("INSERT INTO answers (sentence_id, phone_id, paite, register, status, writer_id, created_at) VALUES (?1, 'p', 'x', 'both', 'accepted', ?2, ?3) RETURNING id").bind(sid, writer, at).first<{ id: number }>();
  await env.DB.prepare("INSERT INTO reviews (sentence_id, reviewer_email, decision, accepted_answer_id, final_paite, undone_at) VALUES (?1, 'r', 'accept', ?2, 'x', ?3)").bind(sid, a!.id, o.undone ? "2027-01-15 10:00:00" : null).run();
};
const recording = async (writer: number, at: string, status = "accepted") => {
  const [sid] = await addSentences(`Rec ${++k}`);
  const r = await env.DB.prepare("INSERT INTO reviews (sentence_id, reviewer_email, decision, final_paite) VALUES (?1, 'r', 'accept', 'x') RETURNING id").bind(sid).first<{ id: number }>();
  await env.DB.prepare("INSERT INTO recordings (review_id, sentence_id, paite, phone_id, r2_key, mime, bytes, duration_ms, consent, status, reviewed_at, writer_id) VALUES (?1, ?2, 'x', 'p', ?3, 'audio/webm', 1, 1, 'c', ?4, ?5, ?6)").bind(r!.id, sid, `k${k}`, status, at, writer).run();
};
const wordRecording = (writer: number, at: string) => env.DB.prepare("INSERT INTO word_recordings (slug, word, phone_id, r2_key, mime, bytes, duration_ms, consent, status, reviewed_at, writer_id) VALUES ('w', 'w', 'p', ?1, 'audio/webm', 1, 1, 'c', 'accepted', ?2, ?3)").bind(`w${++k}`, at, writer).run();
const word = (writer: number, at: string, status = "approved") => env.DB.prepare("INSERT INTO word_submissions (paite, english, phone_id, status, decided_at, writer_id) VALUES ('a', 'b', 'p', ?1, ?2, ?3)").bind(status, at, writer).run();
const setJoined = (id: number, writer: number, ms: number, left: number | null = null) => env.DB.prepare("UPDATE group_members SET joined_at = ?3, left_at = ?4 WHERE group_id = ?1 AND writer_id = ?2").bind(id, writer, ms, left).run();
const board = async (id: number, who: { cookie: string }) => ((await (await get(`/api/groups/${id}`, who)).json()) as any).board;
const stored = (id: number) => env.DB.prepare("SELECT * FROM group_counts WHERE group_id = ?1").bind(id).first<any>();

describe("group boards", () => {
  it("counts a member's checked work after joining, by month and all time", async () => {
    const lead = await makeAccount({ name: "Lead" }), pal = await makeAccount({ name: "Pal" });
    const id = await make(lead);
    await join(id, pal);
    await setJoined(id, pal.id, Date.UTC(2026, 10, 10));
    await sentence(pal.id, AFTER); await sentence(pal.id, LAST_MONTH); await sentence(pal.id, "2026-11-01 09:00:00"); // before joining
    await recording(pal.id, AFTER); await wordRecording(pal.id, AFTER); await wordRecording(pal.id, LAST_MONTH);
    await word(pal.id, AFTER); await word(pal.id, LAST_MONTH);
    expect(await board(id, lead)).toEqual({ month: { sentences: 1, recordings: 2, words: 1 }, all: { sentences: 2, recordings: 3, words: 2 } });
  });

  it("leaves out undone reviews, pending clips and words, other groups, and time after leaving", async () => {
    const lead = await makeAccount({ name: "Lead" }), pal = await makeAccount({ name: "Pal" }), other = await makeAccount({ name: "Other" });
    const id = await make(lead);
    await join(id, pal);
    await setJoined(id, pal.id, Date.UTC(2027, 0, 1), Date.UTC(2027, 0, 15, 8, 30));
    await sentence(pal.id, "2027-01-10 09:00:00");
    await sentence(pal.id, AFTER); // after leaving
    await sentence(pal.id, "2027-01-11 09:00:00", { undone: true });
    await recording(pal.id, "2027-01-10 09:00:00", "pending"); await word(pal.id, "2027-01-10 09:00:00", "pending");
    await sentence(other.id, "2027-01-10 09:00:00");
    expect(await board(id, lead)).toEqual({ month: { sentences: 1, recordings: 0, words: 0 }, all: { sentences: 1, recordings: 0, words: 0 } });
  });

  it("refreshes in the cron, and on a page view at most every 10 minutes", async () => {
    const lead = await makeAccount({ name: "Lead" });
    const id = await make(lead);
    expect((await board(id, lead)).all.sentences).toBe(0);
    await sentence(lead.id, AFTER);
    expect((await board(id, lead)).all.sentences).toBe(0); // inside 10 minutes: the stored numbers
    expect(await refreshAllBoards(env, NOW + 1000)).toBe(1);
    expect((await stored(id)).sentences_all).toBe(1);
    await sentence(lead.id, AFTER);
    await env.DB.prepare("UPDATE group_counts SET updated_at = ?2 WHERE group_id = ?1").bind(id, NOW - 11 * 60_000).run();
    expect((await board(id, lead)).all.sentences).toBe(2); // older than 10 minutes: a view refreshes
  });

  it("has no per-person numbers in the API", async () => {
    const lead = await makeAccount({ name: "Lead" }), pal = await makeAccount({ name: "Pal" });
    const id = await make(lead);
    await join(id, pal);
    await sentence(pal.id, AFTER);
    const g = (await (await get(`/api/groups/${id}`, lead)).json()) as any;
    expect(Object.keys(g.board).sort()).toEqual(["all", "month"]);
    for (const m of g.members) expect(Object.keys(m).sort()).toEqual(["id", "leader", "name"]);
    const pg = (await (await get(`/api/groups/${id}`, pal)).json()) as any;
    expect(pg.members).toBeUndefined();
    expect(JSON.stringify(await (await get("/api/groups", pal)).json())).not.toMatch(/"writer/);
  });

  it("wall: public and not hidden only, sorted by name, no member names, leader-only toggle, reviewer hide", async () => {
    await env.DB.prepare("INSERT OR IGNORE INTO reviewers (email, name, added_by) VALUES (?1, 'Rev', 'o')").bind(REV).run();
    const lead = await makeAccount({ name: "Leader Person" }), pal = await makeAccount({ name: "Pal Person" }), b = await makeAccount({ name: "Bee" }), c = await makeAccount({ name: "Cee" });
    const zed = await make(lead, "Zed Family"), alpha = await make(b, "alpha class"), hid = await make(c, "Hidden Group"), priv = await make(await makeAccount({ name: "Pri" }), "Private");
    await join(zed, pal);
    await sentence(lead.id, AFTER);
    expect((await post(`/api/groups/${zed}/wall`, pal, { public: true })).status).toBe(403);
    expect((await post(`/api/groups/${zed}/wall`, lead, { public: true, line: "x".repeat(81) })).status).toBe(400);
    for (const [gid, who, line] of [[zed, lead, "Call 9876543210 now"], [alpha, b, "Sunday school"], [hid, c, ""]] as const) expect((await post(`/api/groups/${gid}/wall`, who, { public: true, line })).status).toBe(200);
    expect((await call("/review/api/groups/hide", { method: "POST", body: JSON.stringify({ id: hid }) })).status).toBe(401);
    expect((await call("/review/api/groups/hide", { method: "POST", body: JSON.stringify({ id: hid }) }, rev)).status).toBe(200);
    const html = await (await call("/groups")).text();
    expect(html.indexOf("alpha class")).toBeGreaterThan(0);
    expect(html.indexOf("alpha class")).toBeLessThan(html.indexOf("Zed Family"));
    expect(html).not.toContain("Hidden Group");
    expect(html).not.toContain("Private");
    expect(html).not.toContain("Leader Person");
    expect(html).not.toContain("Pal Person");
    expect(html).toContain("2 people · 1 verified sentence · 0 recordings · 0 words");
    expect(html).toContain("[number hidden]");
    expect(priv).toBeGreaterThan(0);
    await env.DB.prepare("UPDATE groups SET public = 0, wall_hidden = 0").run();
    expect(await (await call("/groups")).text()).toContain("No groups have joined the wall yet.");
  });

  it("count queries use indexes", async () => {
    for (const q of COUNT_SQL) {
      const plan = (await env.DB.prepare(`EXPLAIN QUERY PLAN ${q}`).bind(1, "2027-01-01 00:00:00").all<{ detail: string }>()).results.map((r) => r.detail).join("\n");
      expect(plan).not.toMatch(/SCAN (answers|reviews|word_submissions|recordings|word_recordings)\b/);
      expect(plan).toMatch(/USING (COVERING )?INDEX/);
    }
  });

  it("renders worker-first with dtop, preloads, and links from /learn", async () => {
    const r = await call("/groups");
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain(dtop("groups"));
    expect(html).toContain("<h1>Groups helping Paite</h1>");
    expect(html).toContain("Families, classes and fellowships adding Paite together.");
    expect(html).toContain('href="/learn/group">Start a group');
    for (const f of ["youngserif-latin", "instrumentserif-italic-latin", "inter-latin"]) expect(html).toContain(`<link rel="preload" href="/fonts/${f}.woff2" as="font" type="font/woff2" crossorigin>`);
    expect(wrangler).toContain('"/groups", "/learn/group"');
    expect(await (await call("/sitemap-pages.xml")).text()).toContain("/groups");
    expect(/<div class="dtop-pop">[^]*?<\/div>/.exec(dtop(""))![0]).toContain('href="/groups"');
  });
});
