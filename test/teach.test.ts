import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import wrangler from "../wrangler.jsonc?raw";
import index from "../public/index.html?raw";
import p404 from "../public/404.html?raw";
import p500 from "../public/500.html?raw";
import privacy from "../public/privacy.html?raw";
import signin from "../public/signin.html?raw";
import del from "../public/account/delete.html?raw";
import { dtop } from "../src/dtop";
import { PACKS } from "../src/say";
import { CREDIT, clearTeachCache, GLOSS_EN_SQL, GLOSS_PAITE_SQL, PHRASE_SQL, READER_SQL, shuffled, SONG_LINES_SQL, SONG_SQL, TOPICS } from "../src/teach";
import { normaliseEnglish } from "../src/text";
import { call, makeAccount, NOW } from "./helpers";

beforeEach(() => clearTeachCache());
const get = (path: string) => call(path, { account: false });
const text = async (path: string) => (await get(path)).text();
// A ?raw import of a .css file comes back empty under vitest; read it from the static assets.
const readCss = async () => (await (env as any).ASSETS.fetch("https://paite.lamkalabs.com/teach.css")).text() as string;

let k = 0;
const gloss = (paite: string, english: string, hidden = 0) => env.DB.prepare("INSERT INTO glossary (paite, english, hidden) VALUES (?1, ?2, ?3)").bind(paite, english, hidden).run();
const FAMILY = ["father", "mother", "son", "daughter", "child", "baby", "brother", "sister"];
const family = async (words = FAMILY) => { for (const w of words) await gloss(`P-${w}`, w); };

/** A verified sentence with an accepted answer. */
async function verified(english: string, paite: string, status = "verified") {
  const s = await env.DB.prepare("INSERT INTO sentences (english, english_key, source, status) VALUES (?1, ?2, 'test', ?3) RETURNING id").bind(english, normaliseEnglish(english), status).first<{ id: number }>();
  const a = await env.DB.prepare("INSERT INTO answers (sentence_id, phone_id, paite, register, status) VALUES (?1, 'p', ?2, 'both', 'accepted') RETURNING id").bind(s!.id, paite).first<{ id: number }>();
  await env.DB.prepare("INSERT INTO reviews (sentence_id, reviewer_email, decision, accepted_answer_id, final_paite) VALUES (?1, 'r', 'accept', ?2, ?3)").bind(s!.id, a!.id, paite).run();
}
const xmas = () => PACKS.find((p) => p.id === "christmas")!.phrases;

async function writer() { return (await makeAccount({ name: "Writer One" })).id; }
async function piece(o: { title?: string; body?: string; kind?: string; licence?: string; status?: string; words?: number; level?: number; kindRow?: string; lang?: string } = {}) {
  const w = await writer(), n = ++k;
  const r = await env.DB.prepare("INSERT INTO writings (writer_id, kind, title, body, lang, status, slug, licence, created_at, updated_at, published_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9, ?9) RETURNING id")
    .bind(w, o.kind ?? "story", o.title ?? `Story ${n}`, o.body ?? "alpha beta gamma delta epsilon", o.lang ?? "pck", o.status ?? "published", `story-${n}`, o.licence ?? "CC-BY-4.0", NOW).first<{ id: number }>();
  await env.DB.prepare("INSERT INTO reader_levels (kind, ref_id, level, words, sentences, rare, title, sub, author, updated_at) VALUES (?1, ?2, ?3, ?4, 1, 0.1, ?5, ?6, 'Writer One', ?7)")
    .bind(o.kindRow ?? "writing", r!.id, o.level ?? 1, o.words ?? 5, o.title ?? `Story ${n}`, o.kind ?? "story", NOW).run();
  return r!.id;
}
async function song(o: { open?: number; status?: string; english?: (string | null)[]; lineStatus?: string } = {}) {
  const n = ++k;
  const s = await env.DB.prepare("INSERT INTO songs (slug, title, lyricist, rights_holder, rights_evidence, open_data, status, added_by, created_at, updated_at) VALUES (?1, ?2, 'A Lyricist', 'The Holder', 'x', ?3, ?4, 'r@example.org', ?5, ?5) RETURNING id")
    .bind(`song-${n}`, `Song ${n}`, o.open ?? 1, o.status ?? "published", NOW).first<{ id: number }>();
  const en = o.english ?? ["First English", "Second English"];
  for (let i = 0; i < en.length; i++) await env.DB.prepare("INSERT INTO song_lines (song_id, part, n, paite, english, status) VALUES (?1, 'Verse 1', ?2, ?3, ?4, ?5)").bind(s!.id, i + 1, `Line ${n}-${i}`, en[i], o.lineStatus ?? "approved").run();
  return s!.id;
}

describe("teach: word lists, cards and worksheets", () => {
  it("topic lists are English only, and every Paite word is a glossary row", async () => {
    for (const t of TOPICS) { expect(t.words.length).toBeLessThanOrEqual(45); expect(t.words.length).toBeGreaterThanOrEqual(16); }
    await family();
    const html = await text("/teach/words/family");
    for (const w of FAMILY) expect(html).toContain(`<td lang="pck">P-${w}</td>`);
    expect(html).toContain("<td>father</td>");
    expect(html).toContain("PAITE DAILY · TEACHING PACK");
    expect(html).toContain("Read each word aloud, then cover the English and say it again.");
  });

  it("a word with no glossary row, or a hidden one, is left out; 'to ' verbs match; the first row wins", async () => {
    await family(FAMILY.slice(0, 7));
    await gloss("P-hidden", "sister", 1);
    await gloss("P-baby-late", "baby");
    await gloss("P-grandma", "to grandmother");
    const html = await text("/teach/words/family");
    expect(html).not.toContain("P-hidden");
    expect(html).not.toContain("P-baby-late");
    expect(html).toContain("<td>grandmother</td><td lang=\"pck\">P-grandma</td>");
    expect(html).not.toContain("<td>sister</td>");
    expect(html).not.toContain("<td>uncle</td>");
  });

  it("a topic under 8 words is not listed and has no page", async () => {
    await family(FAMILY.slice(0, 7));
    expect(await text("/teach")).not.toContain('href="/teach/words/family"');
    for (const kind of ["words", "cards", "sheet"]) expect((await get(`/teach/${kind}/family`)).status).toBe(404);
    await gloss("P-sister", "sister");
    clearTeachCache();
    const ix = await text("/teach");
    expect(ix).toContain('href="/teach/words/family"');
    expect(ix).toContain("8 words");
    expect(ix).toContain('href="/teach/cards/family"');
    expect(ix).not.toContain('href="/teach/sheet/family"'); // a worksheet needs 10
  });

  it("flashcards: 8 to a page, dashed cut lines", async () => {
    const css = await readCss();
    await family(["father", "mother", "son", "daughter", "child", "baby", "brother", "sister", "uncle", "aunt"]);
    const html = await text("/teach/cards/family");
    expect(html.match(/<section class="tp-sheet/g)).toHaveLength(2);
    expect(html.match(/<div class="tp-card">/g)).toHaveLength(16); // 10 cards + 6 empty cells
    expect(html.match(/<div class="tp-card"><small>/g)).toHaveLength(10);
    expect(css).toContain("1px dashed");
    expect(css).toContain("repeat(4,1fr) / repeat(2,1fr)");
  });

  it("the shuffle is deterministic and never the answer order", () => {
    const xs = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    expect(shuffled(xs, "sheet:family")).toEqual(shuffled(xs, "sheet:family"));
    expect([...shuffled(xs, "sheet:family")].sort((a, b) => a - b)).toEqual(xs);
    for (const t of TOPICS) expect(shuffled(xs, `sheet:${t.id}`)).not.toEqual(xs);
    expect(shuffled([1], "x")).toEqual([1]);
  });

  it("worksheet: three pages, the answer key matches, only the topic's words", async () => {
    await family(["father", "mother", "son", "daughter", "child", "baby", "brother", "sister", "uncle", "aunt", "cousin"]);
    await gloss("P-other", "dog");
    const html = await text("/teach/sheet/family");
    expect(html.match(/<section class="tp-sheet/g)).toHaveLength(3);
    expect(html).toContain("Match the words");
    expect(html).toContain("Write the Paite word");
    expect(html).toContain("Answer key");
    expect(html).not.toContain("P-other");
    expect(html).not.toContain("P-cousin"); // ten words only
    const rows = [...html.matchAll(/<td class="tp-n">(\d+)<\/td><td>([^<]*)<\/td><td class="tp-blank"><\/td><td class="tp-n">([A-J])<\/td><td lang="pck">([^<]*)<\/td>/g)];
    expect(rows).toHaveLength(10);
    const byLetter = new Map(rows.map((r) => [r[3], r[4]]));
    const keys = [...html.matchAll(/<li><span class="tp-n">(\d+)<\/span>([A-J])<small>([^<]*?) · <span lang="pck">([^<]*)<\/span><\/small><\/li>/g)];
    expect(keys).toHaveLength(10);
    for (const kk of keys) {
      expect(byLetter.get(kk[2])).toBe(kk[4]);
      expect(kk[4]).toBe(`P-${kk[3]}`);
      expect(rows[Number(kk[1]) - 1]![2]).toBe(kk[3]);
    }
    clearTeachCache();
    expect(await text("/teach/sheet/family")).toBe(html);
  });
});

describe("teach: phrase sheets", () => {
  it("shows only checked Paite, drops pending lines, and needs 4 lines", async () => {
    const lines = xmas();
    await verified(lines[0]!, "Paite one");
    await verified(lines[1]!, "Paite two");
    await verified(lines[2]!, "Paite three");
    await verified(lines[3]!, "Paite pending", "open");
    expect((await get("/teach/phrases/christmas")).status).toBe(404);
    expect(await text("/teach")).not.toContain("/teach/phrases/christmas");
    await verified(lines[4]!, "Paite five");
    await verified(lines[5]!, lines[5]!); // a copy of the English was never translated
    clearTeachCache();
    const html = await text("/teach/phrases/christmas");
    expect(html).toContain('<b lang="pck">Paite one</b>');
    expect(html).toContain('<b lang="pck">Paite five</b>');
    expect(html).not.toContain("Paite pending");
    expect(html).not.toContain(`<p>${lines[5]}</p>`);
    expect(html.match(/class="tp-line2"/g)).toHaveLength(4);
    expect(await text("/teach")).toContain("4 lines");
    expect((await get("/teach/phrases/nothing")).status).toBe(404);
  });
});

describe("teach: readers", () => {
  it("lists only short, easy, published, open-licence writings; no books", async () => {
    const ok = await piece({ title: "Easy story" });
    await piece({ title: "Hard one", level: 3 });
    await piece({ title: "Long one", words: 300 });
    await piece({ title: "Permission one", licence: "permission" });
    await piece({ title: "Withdrawn one", status: "withdrawn" });
    await piece({ title: "Book one", kindRow: "book" });
    await piece({ title: "English one", lang: "en" });
    await piece({ title: "Long poem", kind: "poem", body: Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n") });
    const ix = await text("/teach");
    expect(ix).toContain(`href="/teach/reader/writing-${ok}"`);
    for (const t of ["Hard one", "Long one", "Permission one", "Withdrawn one", "Book one", "English one", "Long poem"]) expect(ix).not.toContain(t);
    const html = await text(`/teach/reader/writing-${ok}`);
    expect(html).toContain("Easy story");
    expect(html).toContain("By Writer One");
    expect(html).toContain("alpha beta gamma delta epsilon");
    expect(html).toContain("Shared under CC BY 4.0");
    expect((await get("/teach/reader/book-1")).status).toBe(404);
  });

  it("Words to know uses glossary meanings only", async () => {
    // The 2000 most used words count as common, so give the corpus more than 2000 words that sort before "gamma".
    for (let i = 0; i < 2750; i += 250) await env.DB.batch(Array.from({ length: 250 }, (_, j) => env.DB.prepare("INSERT INTO glossary (paite, english) VALUES (?1, ?2)").bind(`a${(i + j).toString(26).replace(/[0-9]/g, (d) => "qrstuvwxyz"[Number(d)]).padStart(3, "a")}`, `filler ${i + j}`)));
    const id = await piece({ body: "alpha beta gamma delta" });
    await gloss("Gamma", "third letter");
    const html = await text(`/teach/reader/writing-${id}`);
    expect(html).toContain("Words to know");
    expect(html).toContain('<b lang="pck">gamma</b><span>Third letter</span>');
    expect(html).not.toContain('<b lang="pck">alpha</b>');
  });
});

describe("teach: songs", () => {
  it("lists only published, open, fully translated songs", async () => {
    const ok = await song();
    await song({ open: 0 });
    await song({ status: "translating" });
    await song({ english: ["Only one", null] });
    await song({ lineStatus: "translated" });
    const ix = await text("/teach");
    expect(ix.match(/href="\/teach\/song\/\d+"/g)).toEqual([`href="/teach/song/${ok}"`]);
    expect(ix).toContain("2 lines");
    const html = await text(`/teach/song/${ok}`);
    expect(html).toContain("First English");
    expect(html).toContain("Lyrics: A Lyricist");
    expect(html).toContain("CC BY 4.0, with permission of The Holder");
    expect((await get("/teach/song/99999")).status).toBe(404);
    expect((await get("/teach/song/abc")).status).toBe(404);
  });
});

describe("teach: pages, print and wiring", () => {
  it("index and pack pages render with the shell, fonts, print bar and credit line", async () => {
    await family([...FAMILY, "uncle", "aunt"]);
    await verified(xmas()[0]!, "A"); await verified(xmas()[1]!, "B"); await verified(xmas()[2]!, "C"); await verified(xmas()[3]!, "D");
    const id = await piece();
    const sid = await song();
    const ix = await get("/teach");
    expect(ix.status).toBe(200);
    const home = await ix.text();
    expect(home).toContain(dtop("teach"));
    expect(home).toContain("<h1>Teaching packs</h1>");
    expect(home).toContain("Free printable pages for schools, Sunday schools and families. Every Paite word was checked by a Paite speaker.");
    for (const h of ["Word lists", "Flashcards", "Phrase sheets", "Readers", "Songs"]) expect(home).toContain(`>${h}</h2>`);
    expect(home).toContain('href="/dictionary"');
    expect(home).toContain('href="/read"');
    for (const path of ["/teach/words/family", "/teach/cards/family", "/teach/phrases/christmas", `/teach/reader/writing-${id}`, `/teach/song/${sid}`]) {
      const html = await text(path);
      expect(html, path).toContain("Print or save as PDF");
      expect(html, path).toContain('href="/teach">Back to packs');
      expect(html, path).toContain(CREDIT);
      expect(html, path).toContain('<script src="/teach.js"></script>');
      for (const f of ["youngserif-latin", "instrumentserif-italic-latin", "inter-latin"]) expect(html, path).toContain(`<link rel="preload" href="/fonts/${f}.woff2" as="font" type="font/woff2" crossorigin>`);
      expect(html, path).toContain("paite.lamkalabs.com/teach</span>");
    }
    expect(await text("/teach/sheet/family")).toContain("Answer key");
  });

  it("unknown packs are 404", async () => {
    for (const p of ["/teach/words/nothing", "/teach/nothing/family", "/teach/words/", "/teach/words/family/extra", "/teach/reader/writing-1", "/teach/words/Family"]) expect((await get(p)).status, p).toBe(404);
  });

  it("print CSS: A4 portrait, page breaks, nothing else printed, width fix", async () => {
    const css = await readCss();
    expect(css).toContain("@page{size:A4 portrait;margin:14mm}");
    expect(css).toContain("break-before:page");
    expect(css).toContain("break-inside:avoid");
    expect(css).toContain("main.gl:has(.tp-wrap){display:block}");
    expect(css).toContain("body>*{display:none!important}");
    expect(css).not.toMatch(/font-family:\s*['"]?(?!Instrument)(?:Lora|Georgia)/);
  });

  it("is worker-first, in the nav, the sitemap, /learn, /dictionary and /read", async () => {
    expect(wrangler).toContain('"/teach","/teach/*"');
    expect(await text("/sitemap-pages.xml")).toContain("/teach<");
    expect(/<div class="dtop-pop">[^]*?<\/div>/.exec(dtop(""))![0]).toContain('href="/teach"');
    expect(/<nav class="dtop-sheet"[^]*?<\/nav>/.exec(dtop(""))![0]).toContain('href="/teach"');
    for (const f of [index, p404, p500, privacy, signin, del]) expect(f).toContain('<a href="/teach"><b>Teaching packs<span class="dtop-new">New</span></b><small>Free pages to print for classes</small></a>');
    expect(await text("/learn")).toContain('<a href="/teach">Teaching packs to print</a>');
    expect(await text("/dictionary")).toContain('Print it: <a href="/teach">teaching packs</a>');
    expect(await text("/read")).toContain('href="/teach">teaching packs</a>');
  });

  it("a second view does not query the database", async () => {
    await family();
    await text("/teach/words/family");
    await text("/teach");
    const prep = vi.spyOn(env.DB, "prepare"), batch = vi.spyOn(env.DB, "batch");
    await text("/teach/words/family");
    await text("/teach");
    expect(prep).not.toHaveBeenCalled();
    expect(batch).not.toHaveBeenCalled();
    prep.mockRestore(); batch.mockRestore();
  });
});

describe("teach: query plans", () => {
  const plan = async (q: string, ...bind: unknown[]) => (await env.DB.prepare(`EXPLAIN QUERY PLAN ${q}`).bind(...bind).all<{ detail: string }>()).results.map((r) => r.detail).join("\n");
  it("every lookup is indexed", async () => {
    const en = await plan(GLOSS_EN_SQL(4), "a", "b", "to a", "to b");
    expect(en).toMatch(/USING INDEX glossary_by_english/);
    expect(en).not.toMatch(/SCAN glossary/);
    const pa = await plan(GLOSS_PAITE_SQL(2), "a", "b");
    expect(pa).toMatch(/USING INDEX glossary_unique/);
    expect(pa).not.toMatch(/SCAN glossary/);
    const ph = await plan(PHRASE_SQL(2), "a", "b");
    expect(ph).toMatch(/SEARCH s USING INDEX sqlite_autoindex_sentences_1 \(english_key=\?\)/);
    expect(ph).not.toMatch(/SCAN (sentences|answers|reviews)\b/);
    const rd = await plan(READER_SQL);
    expect(rd).toMatch(/SEARCH l USING INDEX/);
    expect(rd).not.toMatch(/SCAN (writings|reader_levels)\b/);
    expect(await plan(SONG_SQL)).toMatch(/songs USING INDEX songs_status/);
    expect(await plan(SONG_LINES_SQL, 1)).toMatch(/USING (COVERING )?INDEX/);
  });
});
