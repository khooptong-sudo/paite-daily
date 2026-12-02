import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { fold, looksEnglish, lookupWord, searchDictionary, slugOf, wordsMeaning } from "../src/dictionary";
import data from "../src/dictionary.json";
import { hasWord, wikiFor } from "../src/dictionaryextras";
import { addSentences, call, fakeDeps } from "./helpers";

// The dictionary (src/dictionary.ts, src/dictionarypage.ts, public/dict.js).
type W = { head: string; lang: string; slug: string; senses: { text: string; type: string | null }[]; from: string };
type Res = { words: W[]; sentences: { paite: string; english: string }[]; english: boolean };
const NOW = Date.UTC(2026, 11, 2);
const deps = () => fakeDeps({ now: () => NOW });
const get = async (q: string, final = false) => (await (await call(`/api/dictionary?q=${encodeURIComponent(q)}${final ? "&final=1" : ""}`, {}, deps())).json()) as Res;
const rows = data.entries as string[][];

async function verified(english: string, paite: string) {
  const [sid] = await addSentences(english);
  const a = await env.DB.prepare("INSERT INTO answers (sentence_id, paite, register, phone_id, status) VALUES (?1, ?2, 'both', 'p', 'accepted') RETURNING id").bind(sid, paite).first<{ id: number }>();
  await env.DB.prepare("INSERT INTO reviews (sentence_id, reviewer_email, decision, accepted_answer_id, final_paite, register) VALUES (?1, 'rev@example.org', 'accept', ?2, ?3, 'spoken')").bind(sid, a!.id, paite).run();
  await env.DB.prepare("UPDATE sentences SET status = 'verified' WHERE id = ?1").bind(sid).run();
  return sid;
}

describe("dictionary search", () => {
  it("folds case, accents and apostrophes", () => {
    expect(fold("Pa'n")).toBe("pan");
    expect(fold("  Ká’n  hong ")).toBe("kan hong");
    expect(slugOf("Tu’n leh")).toBe("tun-leh");
  });
  it("keeps Paite and English the right way round in both halves", () => {
    expect(rows.find(([p, , , h]) => h === "p" && p === "Tui")![1]).toMatch(/water/);
    expect(rows.find(([, e, , h]) => h === "e" && e === "Water")![0]).toMatch(/^Tui/);
    expect(rows.some(([, , t]) => /\.$/.test(t))).toBe(false);
  });
  it("finds an English word first, as one word", () => {
    const [w] = searchDictionary("water");
    expect(w.head).toBe("Water");
    expect(w.lang).toBe("en");
  });
  it("groups every meaning of a headword together", () => {
    const [w] = searchDictionary("tui");
    expect(w.head).toBe("Tui");
    expect(w.lang).toBe("pck");
    expect(w.senses.length).toBeGreaterThanOrEqual(4);
    expect(w.senses.map((s) => s.text).join(" | ")).toMatch(/water.*egg/);
    expect(searchDictionary("tui").filter((x) => x.head === "Tui" && x.lang === "pck").length).toBe(1);
  });
  it("ignores the apostrophe in a Paite word", () => {
    const [paite] = rows.find(([p, , , h]) => h === "p" && /^[A-Za-z]+['’][a-z]+$/.test(p))!;
    expect(searchDictionary(paite.replace(/['’]/, "")).some((w) => w.head === paite)).toBe(true);
  });
  it("looks a word up both ways for its page", () => {
    expect(lookupWord("tui").some((w) => w.head === "Tui" && w.lang === "pck")).toBe(true);
    expect(wordsMeaning("water").some((w) => w.head === "Tui")).toBe(true);
  });
  it("returns nothing for nothing", () => {
    expect(searchDictionary("   ")).toEqual([]);
    expect(searchDictionary("zzqqxxjj")).toEqual([]);
  });
});

describe("/api/dictionary", () => {
  it("answers with words, community words and sentences", async () => {
    await env.DB.prepare("INSERT INTO glossary (paite, english, note, hidden, created_at) VALUES ('Zingsangkhua', 'tomorrow morning test', 'a test word', 0, 1)").run();
    expect((await get("tomorrow morning test")).words.some((w) => w.head === "Zingsangkhua" && w.from === "glossary")).toBe(true);
    expect((await get("water")).words[0].from).toBe("dictionary");
    expect((await get("")).words).toEqual([]);
  });
  it("shows verified community sentences that use the word or phrase", async () => {
    await verified("Good morning, grandmother.", "Zingkhang hoih, pi.");
    const [unchecked] = await addSentences("Good morning, everyone.");
    await env.DB.prepare("INSERT INTO answers (sentence_id, paite, register, phone_id, status) VALUES (?1, 'Zingkhang hoih, mi theng.', 'both', 'p', 'new')").bind(unchecked).run();
    expect((await get("good morning")).sentences).toEqual([{ paite: "Zingkhang hoih, pi.", english: "Good morning, grandmother." }]);
    expect((await get("zingkhang hoih")).sentences.length).toBe(1);
    expect((await get("morning grandmother")).sentences.length).toBe(1);
    expect((await get("orning")).sentences.length).toBe(0);
  });
  it("remembers a final search that found no word, once per word, for reviewers", async () => {
    await get("qwzlk", false); // typing: not recorded
    expect(await env.DB.prepare("SELECT count(*) AS n FROM dictionary_misses").first<{ n: number }>()).toEqual({ n: 0 });
    await get("Qwzlk", true);
    await get("qwzlk", true);
    await get("water", true); // found: not recorded
    const row = await env.DB.prepare("SELECT q, shown, count FROM dictionary_misses").all();
    expect(row.results).toEqual([{ q: "qwzlk", shown: "qwzlk", count: 2 }]);
    expect(looksEnglish("big water")).toBe(true);
    expect(looksEnglish("qwzlk")).toBe(false);
    const REV = fakeDeps({ now: () => NOW, verifyReviewer: async () => "rev@example.org" });
    const list = await (await call("/review/api/dictionary/misses", {}, REV)).json<{ misses: { q: string; count: number }[] }>();
    expect(list.misses.map((m) => m.q)).toContain("qwzlk");
    expect((await call("/review/api/dictionary/misses/done", { method: "POST", body: JSON.stringify({ q: "qwzlk" }) }, REV)).status).toBe(200);
    const after = await (await call("/review/api/dictionary/misses", {}, REV)).json<{ misses: { q: string }[] }>();
    expect(after.misses.map((m) => m.q)).not.toContain("qwzlk");
    expect((await call("/review/api/dictionary/misses", {}, fakeDeps({ verifyReviewer: async () => null }))).status).toBe(401);
  });
});

describe("dictionary pages", () => {
  it("/dictionary searches without script, and offers to add a missing word", async () => {
    const home = await (await call("/dictionary", {}, deps())).text();
    expect(home).toContain('id="dict-q"');
    expect(home).toContain("/dict.js");
    const hit = await (await call("/dictionary?q=water", {}, deps())).text();
    expect(hit).toContain('href="/dictionary/water"');
    expect(hit).toContain('href="/dictionary/tui"');
    const miss = await (await call("/dictionary?q=qwzlkx", {}, deps())).text();
    expect(miss).toMatch(/<form class="dict-add card" data-offer\s+novalidate>/);
    expect(miss).toContain('name="paite" maxlength="60" value="qwzlkx"');
    expect((await env.DB.prepare("SELECT count FROM dictionary_misses WHERE q = 'qwzlkx'").first<{ count: number }>())!.count).toBe(1);
  });
  it("a word page shows every meaning, the words that mean it, and sentences", async () => {
    await verified("Bring me some water.", "Tui hon honpia in.");
    const r = await call("/dictionary/tui", {}, deps());
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain("<title>Tui · Paite–English Dictionary · Paite Daily</title>");
    expect(html).toContain('<link rel="canonical" href="https://paite.lamkalabs.com/dictionary/tui">');
    expect(html).toMatch(/water, liquid/);
    expect(html).toMatch(/an egg/);
    expect(html).toContain("Tui hon honpia in.");
    expect(html).not.toContain('name="robots"');
    const en = await (await call("/dictionary/water", {}, deps())).text();
    expect(en).toContain("Words That Mean “water”");
  });
  it("sends other spellings to one address, and a word not found to a 404 with the add form", async () => {
    const r = await call("/dictionary/Tui", {}, deps());
    expect(r.status).toBe(301);
    expect(r.headers.get("location")).toMatch(/\/dictionary\/tui$/);
    const nf = await call("/dictionary/qwzlkq", {}, deps());
    expect(nf.status).toBe(404);
    const html = await nf.text();
    expect(html).toContain('name="robots" content="noindex"');
    expect(html).toContain("dict-add");
  });
  it("a word page plays recordings that say the word, and links same/opposite words, proverbs and the wiki", async () => {
    const [sid] = await addSentences("The egg is fresh.");
    const a = await env.DB.prepare("INSERT INTO answers (sentence_id, paite, register, phone_id, status) VALUES (?1, 'Aktui a thak.', 'both', 'p', 'accepted') RETURNING id").bind(sid).first<{ id: number }>();
    const rv = await env.DB.prepare("INSERT INTO reviews (sentence_id, reviewer_email, decision, accepted_answer_id, final_paite, register) VALUES (?1, 'rev@example.org', 'accept', ?2, 'Aktui a thak.', 'spoken') RETURNING id").bind(sid, a!.id).first<{ id: number }>();
    const rec = (paite: string, status: string) => env.DB.prepare(
      `INSERT INTO recordings (review_id, sentence_id, paite, phone_id, contributor_name, r2_key, mime, bytes, duration_ms, consent, status, reviewed_by, reviewed_at)
       VALUES (?1, ?2, ?3, ?5, 'Mang', ?5, 'audio/webm', 5, 2500, 'CC-BY-4.0', ?4, 'rev@example.org', '2026-11-01 10:00:00') RETURNING id`).bind(rv!.id, sid, paite, status, `phone-${status}`).first<{ id: number }>();
    const ok = await rec("Tui a vot hi.", "accepted");
    await rec("Tui a lum hi.", "pending"); // not checked yet: not shown
    await env.DB.prepare("INSERT INTO word_links (paite, other, kind, phone_id, status) VALUES ('Tui', 'Dawntui', 'same', 'x', 'approved'), ('Tui', 'Meikuang', 'opposite', 'x', 'approved'), ('Tui', 'Notyet', 'same', 'x', 'pending')").run();
    await env.DB.prepare("INSERT INTO proverbs (kind, paite, english, explainer, explainer_en, entered_from, status) VALUES ('proverb', 'Tui in suang a vawt.', 'Water wears the stone.', NULL, NULL, 'pai2en', 'live')").run();
    const html = await (await call("/dictionary/tui", {}, deps())).text();
    expect(html).toContain(`data-audio="${ok!.id}"`);
    expect(html).toContain("<mark>Tui</mark> a vot hi.");
    expect(html).not.toContain("Tui a lum hi.");
    expect(html).toContain("Read by Mang");
    expect(html).toContain('<a href="/dictionary/dawntui">Dawntui</a>');
    expect(html).toContain('<a href="/dictionary/meikuang">Meikuang</a>');
    expect(html).not.toContain("Notyet");
    expect(html).toMatch(/<a href="\/proverbs\?s=\d+#p-\d+">Tui in suang a vawt\.<\/a>/);
    // A word known only from a same/opposite pair still has a page.
    expect((await call("/dictionary/dawntui", {}, deps())).status).toBe(200);
    // Wiki articles named after the word, only while the wiki is open.
    await env.WIKI.prepare("INSERT INTO kb_articles (slug, title, status, created_by, published_by, published_at, updated_at, created_at) VALUES ('tui-leh-gam', 'Tui leh Gam', 'published', 'a@example.org', 'b@example.org', 1, 1, 1)").run();
    expect(await wikiFor({ ...env, WIKI_PUBLIC: "1" }, "tui")).toEqual([{ slug: "tui-leh-gam", title: "Tui leh Gam" }]);
    expect(await wikiFor({ ...env, WIKI_PUBLIC: "0" }, "tui")).toEqual([]);
    expect(hasWord("Pa'n hong", "pan")).toBe(true);
    expect(hasWord("Tuikhuk", "tui")).toBe(false);
  });
  it("lists the word pages in /sitemap.xml", async () => {
    const xml = await (await call("/sitemap.xml", {}, deps())).text();
    expect(xml).toContain("<loc>https://paite.lamkalabs.com/dictionary</loc>");
    expect(xml).toContain("<loc>https://paite.lamkalabs.com/dictionary/tui</loc>");
    expect(xml.split("<url>").length).toBeGreaterThan(10_000);
  });
  it("links today's word to its page when it is a headword", async () => {
    const d = await (await call("/api/word-of-day", {}, deps())).json<{ paite: string; slug: string | null }>();
    if (d.slug) expect(lookupWord(d.slug).length).toBeGreaterThan(0);
  });
});
