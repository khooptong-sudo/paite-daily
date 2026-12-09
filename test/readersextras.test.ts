import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import readersJs from "../public/readers.js?raw";
import { buildQuiz, refreshLevels } from "../src/readers";
import { call, makeAccount, NOW } from "./helpers";

const COMMON = new Set(["ka", "pa", "nu", "a", "hoih", "na", "i", "leh", "in", "tui"]);
const TEXT = "Ka pa a hoih. Ka nu a hoih. Lungdam innkuan zingsang khuasa neihsun.";
let n = 0;
async function writing(body = TEXT, status = "published") {
  const w = (await makeAccount({ name: "Pu Writer" })).id;
  const r = await env.DB.prepare("INSERT INTO writings (writer_id, kind, title, body, lang, status, slug, created_at, updated_at, published_at) VALUES (?1, 'story', 'Ka pa', ?2, 'pck', ?3, ?4, ?5, ?5, ?5) RETURNING id").bind(w, body, status, `x-${++n}`, NOW).first<{ id: number }>();
  return r!.id;
}
async function oral(choice = "open", status = "accepted") {
  const t = JSON.stringify([{ n: 1, text: "Ka pa a hoih." }, { n: 2, text: "Ka nu a hoih." }]);
  const r = await env.DB.prepare("INSERT INTO oral_recordings (writer_id, interviewer, speaker_name, show_name, village, language, recorded_at, consent_choice, status, transcript, created_at) VALUES (1, 'Ada', 'Pu Thang', 1, 'Lamka', 'pck', ?1, ?2, ?3, ?4, ?1) RETURNING id").bind(NOW, choice, status, t).first<{ id: number }>();
  for (const [i, ms] of [[1, 4000], [2, 6000]]) await env.DB.prepare("INSERT INTO oral_segments (recording_id, n, r2_key, mime, bytes, duration_ms, sha256, created_at) VALUES (?1, ?2, ?3, 'audio/webm', 40, ?4, 'ab', ?5)").bind(r!.id, i, `oral/${r!.id}/${i}.webm`, ms, NOW).run();
  return r!.id;
}
const gloss = (p: string, e: string) => env.DB.prepare("INSERT INTO glossary (paite, english, hidden, created_at) VALUES (?1, ?2, 0, ?3)").bind(p, e, NOW).run();
async function words(...ps: [string, string][]) {
  // The 2000 most used words count as common: give the corpus 2750 more that sort before the test words.
  for (let i = 0; i < 2750; i += 250) await env.DB.batch(Array.from({ length: 250 }, (_, j) => env.DB.prepare("INSERT INTO glossary (paite, english) VALUES (?1, ?2)").bind(`a${(i + j).toString(26).replace(/[0-9]/g, (d) => "qrstuvwxyz"[Number(d)]).padStart(3, "a")}`, `filler ${i + j}`)));
  for (const [p, e] of ps) await gloss(p, e); }
const FIVE: [string, string][] = [["lungdam", "thank you"], ["innkuan", "family"], ["zingsang", "morning"], ["khuasa", "sun"], ["neihsun", "yesterday"]];
const page = async (kind: string, id: number) => (await call(`/read/${kind}/${id}`)).text();
const post = (body: unknown, cookie: string, headers: Record<string, string> = {}) => call("/api/read/progress", { method: "POST", body: JSON.stringify(body), account: cookie, headers });

describe("read-along", () => {
  it("only oral texts with recordings get a player, with real part lengths", async () => {
    await refreshLevels(env, NOW, COMMON);
    const id = await oral();
    const h = await page("oral", id);
    expect(h).toContain('id="rd-audio"');
    expect(h).toContain('data-parts=\'[{"n":1,"ms":4000},{"n":2,"ms":6000}]\'');
    expect(h).toContain('class="rd-seg" data-n="2"');
    const w = await page("writing", await writing());
    expect(w).not.toContain("rd-audio");
    expect(w).not.toContain("rd-seg");
  });
  it("non-public oral items never appear", async () => {
    for (const [c, s] of [["archive", "accepted"], ["open", "pending"]]) expect((await call(`/read/oral/${await oral(c, s)}`)).status).toBe(404);
  });
});

describe("word quiz", () => {
  it("builds from the text's own words, 4 distinct choices, deterministic", async () => {
    await words(...FIVE, ["pasian", "God"], ["tuni", "today"], ["mawhsak", "sorry"]);
    const id = await writing();
    const h = await page("writing", id);
    expect(h).toContain("Check the words");
    expect(h).toContain("Try again");
    const qs = [...h.matchAll(/<li class="rd-q" data-a="(\d)"><b lang="pck">(\w+)<\/b>(.*?)<\/ol>?/gs)];
    expect((h.match(/class="rd-q"/g) ?? []).length).toBe(5);
    for (const m of h.matchAll(/<li class="rd-q" data-a="(\d)"><b lang="pck">(\w+)<\/b><div[^>]*>(.*?)<\/div>/gs)) {
      expect(TEXT.toLowerCase()).toContain(m[2]);
      const ch = [...m[3].matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((x) => x[1]);
      expect(new Set(ch.map((c) => c.toLowerCase())).size).toBe(4);
      expect(ch[Number(m[1])]).toBe(FIVE.find(([p]) => p === m[2])![1].replace(/^./, (c) => c.toUpperCase()));
    }
    expect(qs.length).toBeGreaterThan(0);
    expect(await page("writing", id)).toBe(h);
  });
  it("no quiz under 3 usable words", async () => {
    await words(...FIVE.slice(0, 2));
    await writing("Lungdam innkuan khuasa neihsun.");
    expect(await page("writing", 1)).not.toContain("Check the words");
    expect(buildQuiz([{ paite: "a", en: "b" }], [], "s")).toEqual([]);
  });
});

describe("word quiz dictionary fallback", () => {
  const qWords = (h: string) => [...h.matchAll(/<b lang="pck">(\w+)<\/b>/g)].map((m) => m[1]);
  it("tops up from the built-in dictionary when the glossary has under 3", async () => {
    await words(["lungdam", "thank you"]);
    const h = await page("writing", await writing("Lungdam khuaizu khosikpi."));
    expect(qWords(h).sort()).toEqual(["khosikpi", "khuaizu", "lungdam"]);
    expect(h).toContain(">Honey<");
    expect(h).toContain(">Pneumonia<");
  });
  it("no quiz when both sources together have under 3", async () => {
    await words(["lungdam", "thank you"]);
    expect(await page("writing", await writing("Lungdam khuaizu zzqxwv."))).not.toContain("Check the words");
  });
  it("the glossary meaning wins over the dictionary", async () => {
    await words(["lungdam", "thank you"], ["khuaizu", "nectar"]);
    const h = await page("writing", await writing("Lungdam khuaizu khosikpi."));
    expect(qWords(h)).toContain("khuaizu");
    expect(h).toContain(">Nectar<");
    expect(h).not.toContain(">Honey<");
  });
});

describe("reading progress", () => {
  it("stores, updates the best score, and lists only the caller's rows", async () => {
    const id = await writing();
    await refreshLevels(env, NOW, COMMON);
    const a = await makeAccount({ name: "Aa" }), b = await makeAccount({ name: "Bb" });
    expect((await post({ kind: "writing", refId: id, score: 3 }, a.cookie)).status).toBe(200);
    await post({ kind: "writing", refId: id, score: 2 }, a.cookie);
    await post({ kind: "writing", refId: id }, a.cookie);
    const ls = await (await call("/api/read/progress", { account: a.cookie })).json<{ items: { kind: string; refId: number; score: number }[] }>();
    expect(ls.items).toEqual([{ kind: "writing", refId: id, score: 3 }]);
    expect(((await (await call("/api/read/progress", { account: b.cookie })).json()) as { items: unknown[] }).items).toEqual([]);
    await post({ kind: "writing", refId: id, score: 5 }, a.cookie);
    expect((await env.DB.prepare("SELECT best_score FROM reading_progress").first<{ best_score: number }>())!.best_score).toBe(5);
  });
  it("validates: unknown text 400, cross-site 403, signed out 401", async () => {
    const id = await writing();
    await refreshLevels(env, NOW, COMMON);
    const a = await makeAccount({ name: "Aa" });
    expect((await post({ kind: "writing", refId: 9999 }, a.cookie)).status).toBe(400);
    expect((await post({ kind: "x", refId: id }, a.cookie)).status).toBe(400);
    expect((await post({ kind: "writing", refId: id, score: 9 }, a.cookie)).status).toBe(400);
    expect((await post({ kind: "writing", refId: id }, a.cookie, { Origin: "https://evil.example" })).status).toBe(403);
    expect((await call("/api/read/progress", { method: "POST", body: JSON.stringify({ kind: "writing", refId: id }), account: false })).status).toBe(401);
    expect((await call("/api/read/progress", { account: false })).status).toBe(401);
  });
  it("merge skips unknown texts and is capped at 500", async () => {
    const id = await writing();
    await refreshLevels(env, NOW, COMMON);
    const a = await makeAccount({ name: "Aa" });
    const items = [{ kind: "writing", refId: id, score: 4 }, ...Array.from({ length: 600 }, (_, i) => ({ kind: "book", refId: i + 1 }))];
    const r = await (await post({ items }, a.cookie)).json<{ saved: number }>();
    expect(r.saved).toBe(1);
    const more = Array.from({ length: 700 }, (_, i) => ({ kind: "book", refId: i + 1 }));
    more.splice(500, 0, { kind: "writing", refId: id } as never);
    expect((await (await post({ items: more }, a.cookie)).json<{ saved: number }>()).saved).toBe(0);
  });
  it("is rate limited at 60 a day", async () => {
    const id = await writing();
    await refreshLevels(env, NOW, COMMON);
    const a = await makeAccount({ name: "Aa" });
    for (let i = 0; i < 60; i++) expect((await post({ kind: "writing", refId: id }, a.cookie)).status).toBe(200);
    expect((await post({ kind: "writing", refId: id }, a.cookie)).status).toBe(429);
  });
  it("queries use indexes", async () => {
    for (const q of ["SELECT kind, ref_id, best_score FROM reading_progress WHERE writer_id = 1 LIMIT 2000", "SELECT max(id) FROM glossary", "SELECT english FROM glossary WHERE id IN (1,2) AND hidden = 0", "SELECT lower(paite) FROM glossary WHERE lower(paite) IN ('a','b') AND hidden = 0", "INSERT INTO reading_progress SELECT 1, kind, ref_id, 1, 1 FROM reader_levels WHERE kind = 'writing' AND ref_id = 1 ON CONFLICT (writer_id, kind, ref_id) DO NOTHING"]) {
      const plan = (await env.DB.prepare(`EXPLAIN QUERY PLAN ${q}`).all<{ detail: string }>()).results.map((r) => r.detail).join(" | ");
      expect(plan, q).not.toMatch(/SCAN (reading_progress|glossary|reader_levels)(?! USING)/);
    }
  });
});

describe("/read hooks", () => {
  it("the list carries tick, count and next hooks; the script uses them", async () => {
    await writing();
    await refreshLevels(env, NOW, COMMON);
    const h = await (await call("/read")).text();
    for (const s of ['data-lv="1"', 'class="rd-count"', 'id="rd-next"', 'class="rd-fin"', "data-t"]) expect(h).toContain(s);
    for (const s of ["rd-count", "rd-next", "/api/read/progress", "of "]) expect(readersJs).toContain(s);
  });
});
