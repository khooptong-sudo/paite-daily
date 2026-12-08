import { esc } from "./contributors";
import { dtop } from "./dtop";
import { FOOTER } from "./footer";
import { wordCounts } from "./keyboard";
import { normalise, wordCount } from "./learn";
import { partsOf, speakerOf, titleOf } from "./oral";
import { hideContacts } from "./privacy";
import { VERIFIED } from "./recordings";
import { paiteWords } from "./spelling";
import type { Env } from "./types";
import { plainMarks } from "./marks";

// Graded readers (plans/047-graded-readers.md): public Paite texts sorted into three levels. No AI text anywhere:
// English shows only from a published translation or an exact verified pair.

const BASE = "https://paite.lamkalabs.com";
const DAY_MS = 86_400_000;
/** The thresholds for the three levels, in one place so they can be tuned. A text is Easy when all three easy
    limits hold, Medium when the medium limits hold, otherwise Harder. */
export const LEVEL_LIMITS = { easy: { avg: 8, rare: 0.15, words: 400 }, medium: { avg: 14, rare: 0.3 } };
export const COMMON_WORDS = 2000;
export const WORDS_PER_MIN = 120;
const BOOK_CHUNKS = 40;
export const LEVEL_NAME: Record<number, string> = { 1: "Easy", 2: "Medium", 3: "Harder" };
const SUB_LABEL: Record<string, string> = { poem: "Poem", story: "Story", article: "Article", note: "Note", book: "Book", oral: "Elder's story" };
const SUB_PLURAL: Record<string, string> = { poem: "Poems", story: "Stories", article: "Articles", note: "Notes", book: "Books", oral: "Elders' stories" };

type Kind = "writing" | "book" | "oral";
type Item = { kind: Kind; id: number; title: string; sub: string; author: string; text: string; href: string };
type Row = { kind: Kind; ref_id: number; level: number; words: number; sentences: number; rare: number; title: string; sub: string; author: string };

export const levelOf = (avg: number, rare: number, words: number) =>
  avg <= LEVEL_LIMITS.easy.avg && rare <= LEVEL_LIMITS.easy.rare && words <= LEVEL_LIMITS.easy.words ? 1 : avg <= LEVEL_LIMITS.medium.avg && rare <= LEVEL_LIMITS.medium.rare ? 2 : 3;

/** Sentences end at . ? ! or a line break; a poem is read by line. */
export const splitSentences = (text: string, byLine: boolean) =>
  (byLine ? text.split(/\n+/) : text.split(/(?<=[.?!])\s+|\n+/)).map((s) => s.trim()).filter((s) => /\p{L}/u.test(s));

export function analyse(text: string, byLine: boolean, common: Set<string>) {
  const ss = splitSentences(text, byLine);
  const words = ss.reduce((n, s) => n + wordCount(s), 0);
  const ws = paiteWords(text);
  const rare = ws.length ? ws.filter((w) => !common.has(w)).length / ws.length : 0;
  return { words, sentences: ss.length, rare, level: levelOf(ss.length ? words / ss.length : 0, rare, words) };
}

// The most frequent corpus words, kept per worker for a day so a page never recounts the corpus.
let common: { at: number; set: Set<string> } | null = null;
let pairs: { at: number; map: Map<string, string> } | null = null;
export const clearReadersCache = () => { common = null; pairs = null; };
export async function commonWords(env: Env, now: number, fresh = false): Promise<Set<string>> {
  if (!fresh && common && now - common.at < DAY_MS) return common.set;
  common = { at: now, set: new Set((await wordCounts(env, now)).slice(0, COMMON_WORDS).map(([w]) => w)) };
  return common.set;
}
/** Verified pairs by normalised Paite, for the sentence gloss. */
async function verified(env: Env, now: number): Promise<Map<string, string>> {
  if (pairs && now - pairs.at < 600_000) return pairs.map;
  const { results } = await env.DB.prepare(`SELECT paite, english FROM (${VERIFIED})`).all<{ paite: string | null; english: string | null }>();
  const map = new Map<string, string>();
  for (const r of results ?? []) { const k = r.paite ? normalise(r.paite) : ""; if (k && r.english?.trim() && !map.has(k)) map.set(k, r.english.trim()); }
  pairs = { at: now, map };
  return map;
}

// ---- eligible texts ----
type WritingRow = { id: number; kind: string; title: string; body: string; slug: string; author: string };
async function writingItems(env: Env, id?: number): Promise<Item[]> {
  const sql = "SELECT w.id, w.kind, w.title, w.body, w.slug, r.name AS author FROM writings w JOIN writers r ON r.id = w.writer_id WHERE w.status = 'published' AND w.lang IN ('pck', 'mixed') AND w.slug IS NOT NULL";
  const { results } = await (id ? env.DB.prepare(`${sql} AND w.id = ?1`).bind(id) : env.DB.prepare(`${sql} ORDER BY w.id`)).all<WritingRow>();
  return results.map((w) => ({ kind: "writing", id: w.id, title: plainMarks(w.title).trim() || "Untitled", sub: w.kind, author: w.author, text: hideContacts(plainMarks(w.body)), href: `/writings/${w.slug}` }));
}
async function bookItems(env: Env, id?: number): Promise<Item[]> {
  const sql = "SELECT id, slug, title, author, kb_source_id FROM books WHERE status = 'ready' AND readable = 1 AND scanned = 0 AND language IN ('pck', 'mixed') AND slug IS NOT NULL AND kb_source_id IS NOT NULL";
  const { results } = await (id ? env.DB.prepare(`${sql} AND id = ?1`).bind(id) : env.DB.prepare(`${sql} ORDER BY id`)).all<{ id: number; slug: string; title: string; author: string; kb_source_id: number }>();
  const out: Item[] = [];
  for (const b of results) {
    if ((await env.WIKI.prepare("SELECT status FROM kb_sources WHERE id = ?1").bind(b.kb_source_id).first<{ status: string }>())?.status !== "approved") continue;
    const { results: ch } = await env.WIKI.prepare("SELECT text FROM kb_chunks WHERE source_id = ?1 ORDER BY ordinal LIMIT ?2").bind(b.kb_source_id, BOOK_CHUNKS).all<{ text: string }>();
    out.push({ kind: "book", id: b.id, title: b.title, sub: "book", author: b.author, text: ch.map((c) => hideContacts(c.text)).join("\n"), href: `/books/${b.slug}` });
  }
  return out;
}
async function oralItems(env: Env, id?: number): Promise<Item[]> {
  const sql = "SELECT * FROM oral_recordings WHERE status = 'accepted' AND consent_choice IN ('open', 'wiki') AND transcript IS NOT NULL AND transcript <> ''";
  const { results } = await (id ? env.DB.prepare(`${sql} AND id = ?1`).bind(id) : env.DB.prepare(`${sql} ORDER BY id`)).all<Parameters<typeof titleOf>[0]>();
  return results.map((r) => ({ kind: "oral" as const, id: (r as { id: number }).id, title: titleOf(r), sub: "oral", author: speakerOf(r), text: partsOf(r).map((p) => hideContacts(p.text)).join("\n"), href: `/oral/${(r as { id: number }).id}` })).filter((i) => i.text.trim());
}
const LOADERS = { writing: writingItems, book: bookItems, oral: oralItems };

const rowOf = (i: Item, c: Set<string>) => ({ i, a: analyse(i.text, i.sub === "poem", c) });
const upsert = (env: Env, i: Item, a: ReturnType<typeof analyse>, now: number) =>
  env.DB.prepare("INSERT INTO reader_levels (kind, ref_id, level, words, sentences, rare, title, sub, author, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10) ON CONFLICT (kind, ref_id) DO UPDATE SET level = ?3, words = ?4, sentences = ?5, rare = ?6, title = ?7, sub = ?8, author = ?9, updated_at = ?10")
    .bind(i.kind, i.id, a.level, a.words, a.sentences, a.rare, i.title, i.sub, i.author, now);

/** The nightly step: work out every eligible text's level, and drop rows for texts that are no longer eligible (one batch: clear, then write). */
export async function refreshLevels(env: Env, now: number, words?: Set<string>): Promise<{ items: number }> {
  const c = words ?? (await commonWords(env, now, true));
  const rows = [...(await writingItems(env)), ...(await bookItems(env)), ...(await oralItems(env))].map((i) => rowOf(i, c)).filter((r) => r.a.words > 0);
  await env.DB.batch([env.DB.prepare("DELETE FROM reader_levels"), ...rows.map((r) => upsert(env, r.i, r.a, now))]);
  return { items: rows.length };
}

// ---- pages ----
const shell = (title: string, desc: string, path: string, body: string, scripts: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)} · Paite Daily</title>
<meta name="theme-color" content="#f5f1e8">
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${BASE}${path}">
<meta property="og:site_name" content="Paite Daily">
<meta property="og:type" content="website">
<meta property="og:locale" content="en_IN">
<meta property="og:url" content="${BASE}${path}">
<meta property="og:title" content="${esc(title)} · Paite Daily">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${BASE}/og.png?v=4">
<meta name="twitter:card" content="summary_large_image">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
<link rel="icon" href="/favicon.ico" sizes="32x32">
<link rel="icon" href="/icons/emblem-small.svg" type="image/svg+xml">
<script>document.documentElement.className="js"</script>
<link rel="preload" href="/fonts/youngserif-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/instrumentserif-italic-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/inter-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/fonts.css">
<link rel="stylesheet" href="/style.css">
<link rel="stylesheet" href="/desktop.css" media="(min-width: 1024px)">
<script src="/theme.js"></script>
<link rel="stylesheet" href="/contributors.css">
<link rel="stylesheet" href="/readers.css">
</head>
<body class="cp blue">
${dtop("read")}
${body}
${scripts}
<script src="/back.js"></script>
<script src="/pwa.js"></script>
<script src="/track.js"></script>
</body></html>`;
const html = (s: string, cache: string) => new Response(s, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": cache } });

const minutes = (words: number) => Math.max(1, Math.ceil(words / WORDS_PER_MIN));
const card = (r: Row) => `<li><a class="rd-card" href="/read/${r.kind}/${r.ref_id}" data-k="${r.kind}:${r.ref_id}"><b>${esc(r.title)}</b><small>${esc(SUB_LABEL[r.sub] ?? r.sub)} · ${esc(r.author)} · ${minutes(r.words)} min read</small><span class="rd-fin" hidden>&#10003; Finished</span></a></li>`;

async function renderList(env: Env, url: URL, now: number): Promise<Response> {
  const count = await env.DB.prepare("SELECT count(*) AS n FROM reader_levels").first<{ n: number }>();
  if (!count?.n) await refreshLevels(env, now);
  const { results } = await env.DB.prepare("SELECT kind, ref_id, level, words, sentences, rare, title, sub, author FROM reader_levels ORDER BY title COLLATE NOCASE, ref_id").all<Row>();
  const subs = Object.keys(SUB_LABEL).filter((s) => results.some((r) => r.sub === s));
  const f = url.searchParams.get("kind") ?? "";
  const kind = subs.includes(f) ? f : "";
  const chips = ["", ...subs].map((s) => `<a class="rd-chip" href="${s ? `/read?kind=${s}` : "/read"}"${s === kind ? ' aria-current="true"' : ""}>${s ? SUB_PLURAL[s] : "All"}</a>`).join("");
  const sections = [1, 2, 3].map((lv) => {
    const rows = results.filter((r) => r.level === lv && (!kind || r.sub === kind));
    return `<section class="dy rd-sec" aria-labelledby="rd-h${lv}"><h2 class="dy-l" id="rd-h${lv}">${LEVEL_NAME[lv]}</h2>${rows.length ? `<ul class="rd-list">${rows.map(card).join("")}</ul>` : '<p class="rd-more">More soon.</p>'}</section>`;
  }).join("");
  const body = `<header class="hero"><div class="hero-nav"><a class="back" href="/" data-back><span aria-hidden="true">&larr;</span> Back</a></div><h1>Read Paite</h1><p>Stories, poems and articles by Paite writers, sorted from easy to harder. Tap any word to see what it means.</p></header>
<main class="gl">
<div class="dy-wrap rd">
<nav class="rd-chips" aria-label="Kind">${chips}</nav>
${sections}
<p class="rd-more">Print it: <a class="rd-link" href="/teach">teaching packs</a></p>
</div>
${FOOTER}
</main>`;
  return html(shell("Read Paite", "Stories, poems and articles by Paite writers, sorted from easy to harder. Tap any word to see what it means.", "/read", body, '<script src="/readers.js"></script>'), "public, max-age=300");
}

const WORD = /\p{L}[\p{L}'’]*/gu;
function words(s: string): string {
  let out = "", i = 0;
  for (const m of s.matchAll(WORD)) { out += esc(s.slice(i, m.index)) + `<span class="tw" role="button" tabindex="0">${esc(m[0])}</span>`; i = m.index! + m[0].length; }
  return out + esc(s.slice(i));
}
/** The text as paragraphs; every Paite word is a tap target, and a sentence that exactly equals a verified pair gets an EN button. */
function renderText(text: string, poem: boolean, gloss: Map<string, string>): string {
  return text.split("\n").map((l) => l.trim()).filter(Boolean).map((line) => {
    const inner = (poem ? [line] : line.split(/(?<=[.?!])\s+/)).map((s) => {
      const en = gloss.get(normalise(s));
      return words(s) + (en ? ` <button type="button" class="rd-en" aria-expanded="false" aria-label="Show English">EN</button><span class="rd-e" lang="en" hidden>${esc(en)}</span>` : "");
    }).join(" ");
    return `<p${poem ? ' class="rd-poem"' : ""}>${inner}</p>`;
  }).join("");
}

async function renderItem(env: Env, kind: Kind, id: number, now: number): Promise<Response | null> {
  const item = (await LOADERS[kind](env, id))[0];
  if (!item) return null;
  const c = await commonWords(env, now);
  let lv = await env.DB.prepare("SELECT level, words FROM reader_levels WHERE kind = ?1 AND ref_id = ?2").bind(kind, id).first<{ level: number; words: number }>();
  if (!lv) { const a = analyse(item.text, item.sub === "poem", c); if (!a.words) return null; await upsert(env, item, a, now).run(); lv = a; }
  const en = kind === "writing" ? await env.DB.prepare("SELECT slug FROM writings WHERE translation_of = ?1 AND status = 'published' AND lang = 'en' AND slug IS NOT NULL ORDER BY id LIMIT 1").bind(id).first<{ slug: string }>() : null;
  const segs = kind === "oral" ? (await env.DB.prepare("SELECT n FROM oral_segments WHERE recording_id = ?1 ORDER BY n").bind(id).all<{ n: number }>()).results : [];
  const { results: all } = await env.DB.prepare("SELECT kind, ref_id, level, words, sentences, rare, title, sub, author FROM reader_levels WHERE level = ?1 AND NOT (kind = ?2 AND ref_id = ?3)").bind(lv.level, kind, id).all<Row>();
  const keyOf = (k: string, n: number) => `${k}:${String(n).padStart(10, "0")}`, me = keyOf(kind, id);
  const sorted = all.sort((a, b) => keyOf(a.kind, a.ref_id).localeCompare(keyOf(b.kind, b.ref_id)));
  const at = sorted.findIndex((r) => keyOf(r.kind, r.ref_id) > me);
  const next = (at < 0 ? sorted : [...sorted.slice(at), ...sorted.slice(0, at)]).slice(0, 2);
  const lang = kind === "writing" && item.sub !== "poem" ? "und" : "pck";
  const audio = segs.length ? `<section class="rd-audio" aria-labelledby="rd-lis"><h2 class="dy-l" id="rd-lis">Listen while you read</h2>${segs.map((s) => `<p><span>Part ${s.n}</span><audio controls preload="none" src="/audio/oral/${id}/${s.n}"></audio></p>`).join("")}</section>` : "";
  const body = `<header class="hero"><div class="hero-nav"><a class="back" href="/read"><span aria-hidden="true">&larr;</span> Read Paite</a></div><h1>${esc(item.title)}</h1><p>${esc(item.author)}</p></header>
<main class="gl">
<div class="dy-wrap rd">
<p class="rd-meta"><span class="rd-badge">Level ${lv.level} · ${LEVEL_NAME[lv.level]}</span> ${esc(SUB_LABEL[item.sub] ?? item.sub)} · ${minutes(lv.words)} min read</p>
<p class="rd-meta"><a class="rd-link" href="${esc(item.href)}">Original page</a>${en ? ` <a class="rd-link" href="/writings/${esc(en.slug)}">Read in English</a>` : ""}</p>
<div class="rd-tools" role="group" aria-label="Text size"><button type="button" id="rd-minus" aria-label="Smaller text">A&minus;</button><button type="button" id="rd-plus" aria-label="Larger text">A+</button></div>
${audio}
<article class="rd-text" id="rd-text" lang="${lang}">${renderText(item.text, item.sub === "poem", await verified(env, now))}</article>
<section class="dy rd-end" aria-labelledby="rd-end-h"><h2 class="dy-l" id="rd-end-h">Done?</h2><button type="button" class="rd-done" id="rd-done" data-k="${kind}:${id}">I finished this</button><p class="dy-st" id="rd-ok" role="status" aria-live="polite"></p>
${next.length ? `<h2 class="dy-l">Next, at the same level</h2><ul class="rd-list">${next.map(card).join("")}</ul>` : ""}</section>
</div>
${FOOTER}
</main>
<div class="wp" id="wp" role="dialog" aria-live="polite" hidden></div>`;
  return html(shell(item.title, `${item.title}: a Paite text for readers, level ${lv.level}. Tap any word to see what it means.`, `/read/${kind}/${id}`, body, '<script src="/tapword.js"></script><script src="/readers.js"></script>'), "no-store");
}

/** GET /read and /read/<writing|book|oral>/<id>. Null when there is no such page (the caller falls through to the 404 page). */
export async function handleReaders(env: Env, url: URL, now: number): Promise<Response | null> {
  if (url.pathname === "/read" || url.pathname === "/read/") return renderList(env, url, now);
  const m = /^\/read\/(writing|book|oral)\/(\d{1,9})$/.exec(url.pathname);
  return m ? renderItem(env, m[1] as Kind, Number(m[2]), now) : null;
}
