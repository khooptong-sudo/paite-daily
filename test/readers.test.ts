import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import wrangler from "../wrangler.jsonc?raw";
import tapword from "../public/tapword.js?raw";
import la from "../public/la.js?raw";
import { dtop } from "../src/dtop";
import { analyse, levelOf, LEVEL_LIMITS, refreshLevels } from "../src/readers";
import { addSentences, call, makeAccount, NOW } from "./helpers";

const COMMON = new Set(["ka", "pa", "nu", "a", "hoih", "na", "i", "leh", "in", "tui"]);
const EASY = "Ka pa a hoih. Ka nu a hoih.";
const MEDIUM = "Ka pa a hoih leh ka nu a hoih leh khua. Ka pa a hoih leh ka nu a hoih leh lam.";
const HARD = Array.from({ length: 20 }, () => "ka").join(" ") + " zou. " + Array.from({ length: 20 }, () => "nu").join(" ") + " zou.";

let n = 0;
async function writing(o: { body?: string; kind?: string; lang?: string; status?: string; title?: string; translationOf?: number; writer?: number } = {}) {
  const w = o.writer ?? (await makeAccount({ name: "Pu Writer" })).id;
  const slug = `w-${++n}`;
  const r = await env.DB.prepare("INSERT INTO writings (writer_id, kind, title, body, lang, status, slug, translation_of, created_at, updated_at, published_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9, ?9) RETURNING id")
    .bind(w, o.kind ?? "story", o.title ?? "Ka pa", o.body ?? EASY, o.lang ?? "pck", o.status ?? "published", slug, o.translationOf ?? null, NOW).first<{ id: number }>();
  return { id: r!.id, slug };
}
async function source(status = "approved", chunks = [EASY]) {
  const s = await env.WIKI.prepare("INSERT INTO kb_sources (kind, title, language, rights, trust, status, added_by, created_at, updated_at) VALUES ('book', 'B', 'pck', 'open', 2, ?1, 'o@example.org', 1, 1) RETURNING id").bind(status).first<{ id: number }>();
  for (const [i, t] of chunks.entries()) await env.WIKI.prepare("INSERT INTO kb_chunks (source_id, ordinal, locator, text, sha256) VALUES (?1, ?2, ?3, ?4, 'x')").bind(s!.id, i, `page ${i + 1}`, t).run();
  return s!.id;
}
async function book(o: { status?: string; readable?: number; scanned?: number; source?: string } = {}) {
  const sid = await source(o.source ?? "approved", [EASY]);
  const r = await env.DB.prepare("INSERT INTO books (slug, title, author, language, kb_source_id, r2_key, size, pages, page_w, page_h, scanned, readable, status, added_by, created_at, updated_at) VALUES (?1, 'Laibu', 'Pi Author', 'pck', ?2, 'k', 1, 1, 1, 1, ?3, ?4, ?5, 'o@example.org', 1, 1) RETURNING id")
    .bind(`laibu-${++n}`, sid, o.scanned ?? 0, o.readable ?? 1, o.status ?? "ready").first<{ id: number }>();
  return r!.id;
}
async function oral(o: { status?: string; choice?: string; transcript?: string | null } = {}) {
  const t = o.transcript === undefined ? JSON.stringify([{ n: 1, text: EASY }]) : o.transcript;
  const r = await env.DB.prepare("INSERT INTO oral_recordings (writer_id, interviewer, speaker_name, show_name, village, language, recorded_at, consent_choice, status, transcript, created_at) VALUES (1, 'Ada', 'Pu Thang', 1, 'Lamka', 'pck', ?1, ?2, ?3, ?4, ?1) RETURNING id")
    .bind(NOW, o.choice ?? "open", o.status ?? "accepted", t).first<{ id: number }>();
  await env.DB.prepare("INSERT INTO oral_segments (recording_id, n, r2_key, mime, bytes, duration_ms, sha256, created_at) VALUES (?1, 1, ?2, 'audio/webm', 40, 1000, 'ab', ?3)").bind(r!.id, `oral/${r!.id}/1.webm`, NOW).run();
  return r!.id;
}
const levels = async () => (await env.DB.prepare("SELECT kind, ref_id, level FROM reader_levels ORDER BY kind, ref_id").all<{ kind: string; ref_id: number; level: number }>()).results;
const refresh = () => refreshLevels(env, NOW, COMMON);

describe("levels", () => {
  it("land in the expected level, and the limits sit in one constant", () => {
    expect(analyse(EASY, false, COMMON).level).toBe(1);
    expect(analyse(MEDIUM, false, COMMON).level).toBe(2);
    expect(analyse(HARD, false, COMMON).level).toBe(3);
    expect(LEVEL_LIMITS).toEqual({ easy: { avg: 8, rare: 0.15, words: 400 }, medium: { avg: 14, rare: 0.3 } });
    expect(levelOf(8, 0.15, 400)).toBe(1);
    expect(levelOf(8, 0.15, 401)).toBe(2);
    expect(levelOf(14, 0.3, 900)).toBe(2);
    expect(levelOf(14.1, 0, 10)).toBe(3);
  });
  it("a poem is read by line", () => {
    const poem = "Ka pa a hoih ka nu a hoih leh ka pa\nka nu";
    expect(analyse(poem, true, COMMON).sentences).toBe(2);
    expect(analyse(poem, false, COMMON).sentences).toBe(2);
  });
});

describe("eligibility", () => {
  it("writings: published Paite or mixed only", async () => {
    const ok = await writing(); const mixed = await writing({ lang: "mixed" });
    for (const status of ["draft", "pending", "withdrawn", "rejected"]) await writing({ status });
    await writing({ lang: "en" });
    await refresh();
    expect((await levels()).map((r) => r.ref_id)).toEqual([ok.id, mixed.id]);
  });
  it("books need ready, readable, born-digital text and an approved source", async () => {
    const ok = await book();
    await book({ status: "uploading" }); await book({ readable: 0 }); await book({ scanned: 1 }); await book({ source: "pending" });
    await refresh();
    expect(await levels()).toEqual([{ kind: "book", ref_id: ok, level: 1 }]);
  });
  it("oral needs accepted, open or wiki consent and a transcript", async () => {
    const a = await oral(), b = await oral({ choice: "wiki" });
    await oral({ choice: "archive" }); await oral({ status: "pending" }); await oral({ status: "withdrawn" }); await oral({ transcript: null }); await oral({ transcript: "" });
    await refresh();
    expect((await levels()).map((r) => r.ref_id)).toEqual([a, b]);
  });
  it("a refresh drops rows that are no longer eligible", async () => {
    const w = await writing();
    await refresh();
    expect(await levels()).toHaveLength(1);
    await env.DB.prepare("UPDATE writings SET status = 'withdrawn' WHERE id = ?1").bind(w.id).run();
    await refresh();
    expect(await levels()).toEqual([]);
  });
});

describe("pages", () => {
  it("/read lists by level on first request, with the shell, nav and fonts, and is worker-first", async () => {
    await writing({ title: "Easy one" });
    await writing({ title: "Medium one", body: MEDIUM });
    await writing({ title: "Hard one", body: HARD });
    await writing({ title: "Secret draft", status: "draft" });
    await refresh();
    const r = await call("/read");
    expect(r.status).toBe(200);
    const h = await r.text();
    expect(h).toContain(dtop("read"));
    for (const f of ["youngserif-latin", "instrumentserif-italic-latin", "inter-latin"]) expect(h).toContain(`<link rel="preload" href="/fonts/${f}.woff2" as="font" type="font/woff2" crossorigin>`);
    expect(h).toContain("Stories, poems and articles by Paite writers, sorted from easy to harder. Tap any word to see what it means.");
    const sec = (id: string) => new RegExp(`id="${id}">[^]*?</section>`).exec(h)![0];
    expect(sec("rd-h1")).toContain("Easy one");
    expect(sec("rd-h2")).toContain("Medium one");
    expect(sec("rd-h3")).toContain("Hard one");
    expect(h).not.toContain("Secret draft");
    expect(wrangler).toMatch(/"run_worker_first":[^\]]*"\/read","\/read\/\*"/);
  });
  it("the first request fills an empty levels table", async () => {
    await writing({ title: "Fresh" });
    expect(await levels()).toEqual([]);
    expect(await (await call("/read")).text()).toContain("Fresh");
    expect(await levels()).toHaveLength(1);
  });
  it("an empty level says More soon, and the kind filter works", async () => {
    await writing({ title: "A poem", kind: "poem" }); await writing({ title: "A story" });
    const h = await (await call("/read?kind=poem")).text();
    expect(h).toContain("A poem"); expect(h).not.toContain("A story");
    expect(h).toContain("More soon.");
  });
  it("a writing renders words as tap targets and escapes the text", async () => {
    const w = await writing({ title: "T<b>x", body: "Ka pa <script>alert(1)</script> a hoih." });
    const h = await (await call(`/read/writing/${w.id}`)).text();
    expect(h).toContain('<span class="tw" role="button" tabindex="0">hoih</span>');
    expect(h).not.toContain("<script>alert");
    expect(h).toContain("&lt;<span");
    expect(h).toContain("T&lt;b&gt;x");
    expect(h).toContain('id="wp"'); expect(h).toContain('src="/tapword.js"');
    expect(h).toContain(`href="/writings/${w.slug}"`);
    expect(h).toContain("I finished this");
  });
  it("ineligible or missing items are 404", async () => {
    const d = await writing({ status: "draft" });
    expect((await call(`/read/writing/${d.id}`)).status).toBe(404);
    expect((await call("/read/writing/99999")).status).toBe(404);
    expect((await call(`/read/book/${await book({ scanned: 1 })}`)).status).toBe(404);
    expect((await call(`/read/oral/${await oral({ choice: "archive" })}`)).status).toBe(404);
    expect((await call("/read/other/1")).status).toBe(404);
  });
  it("books and oral pages render; oral has a player", async () => {
    const b = await call(`/read/book/${await book()}`);
    expect(b.status).toBe(200);
    expect(await b.text()).toContain('href="/books/');
    const id = await oral();
    const h = await (await call(`/read/oral/${id}`)).text();
    expect(h).toContain("Listen while you read");
    expect(h).toContain(`src="/audio/oral/${id}/1"`);
    expect(h).toContain(`href="/oral/${id}"`);
  });
  it("Read in English shows only with a published English translation", async () => {
    const w = await writing();
    expect(await (await call(`/read/writing/${w.id}`)).text()).not.toContain("Read in English");
    const draft = await writing({ lang: "en", status: "draft", translationOf: w.id });
    expect(await (await call(`/read/writing/${w.id}`)).text()).not.toContain("Read in English");
    const en = await writing({ lang: "en", translationOf: w.id });
    const h = await (await call(`/read/writing/${w.id}`)).text();
    expect(h).toContain("Read in English");
    expect(h).toContain(`href="/writings/${en.slug}"`);
    expect(h).not.toContain(draft.slug);
  });
  it("a sentence gets EN only when it exactly equals a verified pair", async () => {
    const [sid] = await addSentences("My father is good.");
    const a = await env.DB.prepare("INSERT INTO answers (sentence_id, phone_id, paite, register, status) VALUES (?1, 'p', 'Ka pa a hoih.', 'both', 'accepted') RETURNING id").bind(sid).first<{ id: number }>();
    await env.DB.prepare("INSERT INTO reviews (sentence_id, reviewer_email, decision, accepted_answer_id, final_paite) VALUES (?1, 'r@example.org', 'accept', ?2, 'Ka pa a hoih.')").bind(sid, a!.id).run();
    const w = await writing({ body: "Ka pa a hoih. Ka nu a hoih leh." });
    const h = await (await call(`/read/writing/${w.id}`)).text();
    expect(h.match(/class="rd-en"/g)).toHaveLength(1);
    expect(h).toContain("My father is good.");
    const w2 = await writing({ body: "Ka pa a hoih leh." });
    expect(await (await call(`/read/writing/${w2.id}`)).text()).not.toContain('class="rd-en"');
  });
  it("suggests two others at the same level", async () => {
    const ids = [await writing({ title: "One" }), await writing({ title: "Two" }), await writing({ title: "Three" }), await writing({ title: "Four" })];
    await refresh();
    const h = await (await call(`/read/writing/${ids[0].id}`)).text();
    const next = /Next, at the same level[^]*?<\/ul>/.exec(h)![0];
    expect(next.match(/<li>/g)).toHaveLength(2);
    expect(next).not.toContain(`/read/writing/${ids[0].id}"`);
  });
});

describe("shared pieces", () => {
  it("tapword.js carries the look-up, la.js keeps the search, and the song page loads both", async () => {
    expect(tapword).toContain("/api/dictionary?q=");
    expect(la).not.toContain("/api/dictionary");
    expect(la).toContain("la-q");
    const s = await env.DB.prepare("INSERT INTO songs (slug, title, rights_holder, rights_evidence, open_data, status, added_by, created_at, updated_at) VALUES ('zai', 'Zai', 'x', 'x', 1, 'published', 'r@example.org', ?1, ?1) RETURNING id").bind(NOW).first<{ id: number }>();
    await env.DB.prepare("INSERT INTO song_lines (song_id, part, n, paite, status) VALUES (?1, 'Verse 1', 1, 'Ka pa', 'open')").bind(s!.id).run();
    const r = await call("/la/zai");
    expect(r.status).toBe(200);
    const h = await r.text();
    expect(h).toContain('src="/tapword.js');
    expect(h).toContain('src="/la.js');
    expect(h).toContain('class="tw"');
  });
  it("dtop carries the link in both menus", () => {
    const h = dtop("");
    expect(/<div class="dtop-pop">[^]*?<\/div>/.exec(h)![0]).toContain('href="/read"');
    expect(/<nav class="dtop-sheet"[^]*?<\/nav>/.exec(h)![0]).toContain('href="/read"');
  });
});
