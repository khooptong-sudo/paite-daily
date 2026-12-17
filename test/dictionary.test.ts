import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { didYouMean, entryByKey, fold, looksEnglish, lookupWord, searchDictionary, slugOf, wordsMeaning } from "../src/dictionary";
import data from "../src/dictionary.json";
import dictJs from "../public/dict.js?raw";
import { dictionarySlugs } from "../src/dictionarypage";
import { hasWord, wikiFor } from "../src/dictionaryextras";
import { forgetEdits, isMessy, parseSenses } from "../src/dictionaryedits";
import { addSentences, call, fakeDeps, session } from "./helpers";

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
    expect(en).toContain("Words that mean “water”");
    // One card per word, with its headword as the page's heading and a way to suggest a correction.
    expect(html.match(/class="card dict-word-card"/g)?.length).toBe(1);
    expect(html).toContain('<h1 lang="pck">Tui</h1>');
    expect(html).toContain("<summary>Suggest a correction</summary>");
  });
  it("a multi-word entry's own slug serves 200, and every sitemap slug round-trips", async () => {
    const slugs = dictionarySlugs();
    const multi = slugs.find((s) => s.includes("-"))!;
    expect(multi).toBeTruthy();
    expect((await call(`/dictionary/${encodeURIComponent(multi)}`, {}, deps())).status).toBe(200);
    expect(slugs.filter((s) => slugOf(s.replace(/-/g, " ")) !== s)).toEqual([]);
    const r = await call(`/dictionary/${multi.toUpperCase()}`, {}, deps());
    expect(r.status).toBe(301);
    expect(r.headers.get("location")).toMatch(new RegExp(`/dictionary/${multi}$`));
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
  it("did you mean: near headwords for a search that found nothing", async () => {
    expect(didYouMean("watre").map((s) => s.head)).toContain("Water");
    expect(didYouMean("zq")).toEqual([]);
    const d = await get("watre");
    expect(d.words).toEqual([]);
    expect((d as unknown as { suggest: { head: string }[] }).suggest.map((s) => s.head)).toContain("Water");
    expect(await (await call("/dictionary?q=watre", {}, deps())).text()).toMatch(/Did you mean <a href="\/dictionary\/water">Water<\/a>/);
  });
  it("lists the word pages in /sitemap.xml", async () => {
    const xml = (await (await call("/sitemap-pages.xml", {}, deps())).text()) + (await (await call("/sitemap-dictionary.xml", {}, deps())).text());
    expect(xml).toContain("<loc>https://paite.lamkalabs.com/dictionary</loc>");
    expect(xml).toContain("<loc>https://paite.lamkalabs.com/dictionary/tui</loc>");
    expect(xml.split("<url>").length).toBeGreaterThan(10_000);
  });
  it("links today's word to its page when it is a headword", async () => {
    const d = await (await call("/api/word-of-day", {}, deps())).json<{ paite: string; slug: string | null }>();
    if (d.slug) expect(lookupWord(d.slug).length).toBeGreaterThan(0);
  });
});

describe("fixing the dictionary", () => {
  const REV = () => fakeDeps({ now: () => NOW, verifyReviewer: async () => "rev@example.org" });
  const rpost = (path: string, body: unknown) => call(path, { method: "POST", body: JSON.stringify(body) }, REV());
  const rget = async <T>(path: string) => (await call(path, {}, REV())).json<T>();
  it("reads meanings one per line, with an optional part of speech", () => {
    expect(parseSenses("water | noun\n\n2. an egg\nto melt|verb")).toEqual([{ text: "water", type: "noun" }, { text: "an egg", type: null }, { text: "to melt", type: "verb" }]);
    expect(parseSenses("   ")).toBeNull();
    expect(isMessy(entryByKey("en|water")!)).toBe(true); // "Tui, Tuisik v. Tuibuak adj. …"
    expect(isMessy(entryByKey("pck|tui")!)).toBe(false);
  });
  it("a visitor suggests a correction; a reviewer applies it and the page and search show it", async () => {
    forgetEdits();
    const page = await (await call("/dictionary/water", {}, deps())).text();
    expect(page).toContain('data-entry="en|water"');
    const s = await session("phone-fix");
    expect((await call("/api/dictionary/fix", { method: "POST", body: JSON.stringify({ entry: "en|water", suggestion: "x y" }) }, deps())).status).toBe(401); // needs a session
    expect((await call("/api/dictionary/fix", { method: "POST", session: s, body: JSON.stringify({ entry: "en|nothing-here", suggestion: "x y" }) }, deps())).status).toBe(400);
    expect((await call("/api/dictionary/fix", { method: "POST", session: s, body: JSON.stringify({ entry: "en|water", suggestion: "Tui | noun\nTuisik | noun", note: "run together" }) }, deps())).status).toBe(200);
    expect((await call("/review/api/dictionary/fixes", {}, fakeDeps({ verifyReviewer: async () => null }))).status).toBe(401);
    const { fixes } = await rget<{ fixes: { id: number; head: string; current: string; suggestion: string }[] }>("/review/api/dictionary/fixes");
    expect(fixes[0].head).toBe("Water");
    expect(fixes[0].current).toMatch(/Tuisik v\. Tuibuak/);
    expect((await rpost("/review/api/dictionary/fixes/decide", { id: fixes[0].id, apply: true, senses: "Tui | noun\nTuisik | noun\nTuibuak, Tuigel | adjective" })).status).toBe(200);
    const after = await (await call("/dictionary/water?x=1", {}, deps())).text();
    expect(after).toContain("<span>Tuibuak, Tuigel</span> <em>adjective</em>");
    expect(after).not.toContain("Tuisik v. Tuibuak");
    const [w] = (await get("water")).words;
    expect(w.senses.map((s) => s.text)).toEqual(["Tui", "Tuisik", "Tuibuak, Tuigel"]);
    expect((await get("tuigel")).words.some((x) => x.head === "Water")).toBe(true); // found by its new wording
    expect((await rget<{ fixes: unknown[] }>("/review/api/dictionary/fixes")).fixes).toEqual([]);
  });
  it("reviewers tidy run-together entries, open any entry, and can hide one", async () => {
    forgetEdits();
    const m = await rget<{ total: number; at: number; entry: { key: string; head: string; senses: string } }>("/review/api/dictionary/messy");
    expect(m.total).toBeGreaterThan(100);
    expect(m.entry.senses.length).toBeGreaterThan(0);
    const e = await rget<{ key: string; head: string; senses: string }>("/review/api/dictionary/entry?head=Tui");
    expect(e.key).toBe("pck|tui");
    expect((await rpost("/review/api/dictionary/edit", { key: m.entry.key, senses: "" })).status).toBe(400);
    expect((await rpost("/review/api/dictionary/edit", { key: m.entry.key, head: m.entry.head, senses: "one meaning | noun" })).status).toBe(200);
    const m2 = await rget<{ total: number; entry: { key: string } }>(`/review/api/dictionary/messy?after=${m.at}`);
    expect(m2.total).toBe(m.total - 1);
    expect(m2.entry.key).not.toBe(m.entry.key);
    expect((await rpost("/review/api/dictionary/edit", { key: "pck|tui", hidden: true })).status).toBe(200);
    expect(searchDictionary("tui").some((x) => x.head === "Tui")).toBe(true); // the bundled list is unchanged…
    expect((await get("tui")).words.some((x) => x.head === "Tui" && x.lang === "pck")).toBe(false); // …but readers no longer see it
  });
  it("a missed search can be added straight to the word list", async () => {
    await get("Zawlkhawm", true);
    expect((await rpost("/review/api/dictionary/misses/add", { q: "Zawlkhawm", paite: "Zawlkhawm", english: "gathering of friends" })).status).toBe(200);
    expect(await env.DB.prepare("SELECT english, source, reviewed_by FROM glossary WHERE paite = 'Zawlkhawm'").first()).toEqual({ english: "gathering of friends", source: "contributed", reviewed_by: "rev@example.org" });
    expect((await env.DB.prepare("SELECT done FROM dictionary_misses WHERE q = 'zawlkhawm'").first<{ done: number }>())!.done).toBe(1);
  });
});

describe("offline word list", () => {
  it("GET /api/dictionary/all returns the whole list", async () => {
    const r = await call("/api/dictionary/all", {}, deps());
    expect(r.headers.get("cache-control")).toBe("public, max-age=86400");
    const d = (await r.json()) as { v: string; entries: string[][] };
    expect(d.v).toBeTruthy();
    expect(d.entries.length).toBeGreaterThan(20000);
    expect(d.entries[0]).toHaveLength(3);
  });
  it("public/dict.js folds and slugs like the server", async () => {
    const src = dictJs;
    const f = src.match(/const fold = (.*);\n/)![1], s = src.match(/const slugOf = (.*);\n/)![1];
    const js = new Function(`const fold = ${f}; const slugOf = ${s}; return { fold, slugOf };`)() as { fold: (x: string) => string; slugOf: (x: string) => string };
    const sample = rows.filter((_, i) => i % 1100 === 0).map((r) => r[0]).concat(["Pa'n", "  Ká’n  hong ", "Tu’n leh", "Éclair-ish", "ṭhal", "a`b"]);
    expect(sample.length).toBeGreaterThanOrEqual(20);
    for (const w of sample) { expect(js.fold(w)).toBe(fold(w)); expect(js.slugOf(w)).toBe(slugOf(w)); }
  });
});
