import data from "./dictionary.json";
import { applyEdits, loadEdits, matchEdits, type Edit } from "./dictionaryedits";
import { clipFor } from "./dictionaryextras";
import { finalPaite } from "./final";
import type { Env } from "./types";
import { hideContacts } from "./privacy";

// The Paite–English dictionary: the search on the Word of the Day panel and on /dictionary
// (GET /api/dictionary?q=), and the word pages /dictionary/<word> (src/dictionarypage.ts).
// Sources: the "Paite English Dictionary" app's word list (src/dictionary.json, built by
// scripts/build-dictionary.mjs: [paite, english, type, head]), the community glossary (D1 glossary) and
// verified community sentences. Matching ignores case, accents and apostrophes, so "pan" finds "pa'n".
// Results are words, not rows: every meaning of one headword is shown together ("Tui": water; an egg; …).

export type Sense = { text: string; type: string | null };
/** key: the entry's key ("pck|tui", "en|water"), used for reviewers' corrections (src/dictionaryedits.ts). */
export type Word = { head: string; lang: "pck" | "en"; slug: string; senses: Sense[]; from: "dictionary" | "glossary"; note?: string | null; by?: string | null; key?: string; clip?: number | string };
export type Example = { paite: string; english: string };

const MAX_Q = 80, LIMIT = 20;
/** A word or phrase for matching: lower case, no accents, no apostrophes or hyphens, single spaces. */
export const fold = (s: string): string =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/['’‘`ʼ\-]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** The address of a word page: /dictionary/<slug>. */
export const slugOf = (s: string): string => fold(s).replace(/ /g, "-");

/** The words of one side of an entry: the whole text and each comma-separated part. */
const parts = (s: string): string[] => [fold(s), ...s.split(/[,;/]/).map(fold)].filter(Boolean);

const ENTRIES = data.entries as [string, string, string, string][];
type Row = { head: string[]; other: string[]; len: number; key: string };
type Group = { key: string; head: string; lang: "pck" | "en"; rows: number[] };
let index: { rows: Row[]; groups: Map<string, Group> } | null = null;
function idx() {
  if (index) return index;
  const groups = new Map<string, Group>();
  const rows = ENTRIES.map(([paite, english, , h], i) => {
    const p = parts(paite), e = parts(english), headword = h === "p" ? paite : english, lang = h === "p" ? "pck" as const : "en" as const;
    const key = `${lang}|${fold(headword)}`;
    const g = groups.get(key);
    if (g) g.rows.push(i); else groups.set(key, { key, head: headword, lang, rows: [i] });
    return { head: h === "p" ? p : e, other: h === "p" ? e : p, len: headword.length, key };
  });
  index = { rows, groups };
  return index;
}
const toWord = (g: Group): Word => ({
  head: g.head, lang: g.lang, slug: slugOf(g.head), from: "dictionary", key: g.key,
  senses: g.rows.map((i) => { const [paite, english, type] = ENTRIES[i]; return { text: g.lang === "pck" ? english : paite, type: type || null }; }),
});

/** How well a folded text matches the folded query: 0 exact, 1 starts with it, 2 a whole word in it, 3 inside it; -1 no match. */
function score(text: string, q: string): number {
  if (text === q) return 0;
  if (text.startsWith(q)) return 1;
  const at = text.indexOf(q);
  if (at < 0) return -1;
  return text[at - 1] === " " ? 2 : 3;
}
const best = (texts: string[], q: string) => texts.reduce((m, t) => { const s = score(t, q); return s >= 0 && (m < 0 || s < m) ? s : m; }, -1);

/** Words matching a query, best first: how well it matched (a headword before a meaning), then the shorter headword. */
export function searchDictionary(raw: string, limit = LIMIT): (Word & { rank: number })[] {
  const q = fold(raw.slice(0, MAX_Q));
  if (!q) return [];
  const { rows, groups } = idx();
  const got = new Map<string, { r: number; len: number; i: number }>();
  rows.forEach((row, i) => {
    const h = best(row.head, q), o = best(row.other, q);
    if (h < 0 && o < 0) return;
    const r = Math.min(h >= 0 ? h * 2 : 99, o >= 0 ? o * 2 + 1 : 99);
    const was = got.get(row.key);
    if (!was || r < was.r) got.set(row.key, { r, len: row.len, i: was ? Math.min(was.i, i) : i });
  });
  return [...got.entries()]
    .sort(([, a], [, b]) => a.r - b.r || a.len - b.len || a.i - b.i)
    .slice(0, limit)
    .map(([key, m]) => ({ ...toWord(groups.get(key)!), rank: m.r }));
}

/** Every dictionary word whose headword is this word (a Paite word and an English one may share a spelling). */
export function lookupWord(slug: string): Word[] {
  const q = slug.replace(/-/g, " ");
  if (!q) return [];
  const { rows, groups } = idx();
  const keys = new Set<string>();
  rows.forEach((row) => { if (row.head.includes(q)) keys.add(row.key); });
  return [...keys].map((k) => groups.get(k)!).sort((a, b) => a.head.length - b.head.length).map(toWord);
}

/** One dictionary entry by its key, as bundled (before any reviewer's edit). */
export function entryByKey(key: string): Word | null {
  const g = idx().groups.get(key);
  return g ? toWord(g) : null;
}

/** Every entry key, in dictionary order (for reviewers going through entries that need tidying). */
export function allEntryKeys(): string[] {
  return [...idx().groups.keys()];
}

let heads: { f: string; head: string; lang: "pck" | "en" }[] | null = null;
/** Edit distance where two swapped letters count as one typo ("watre" → "water"); stops early once over max. */
function within(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let pp: number[] = [], prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let low = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j], pp[j - 2] + 1);
      if (cur[j] < low) low = cur[j];
    }
    if (low > max) return max + 1;
    pp = prev; prev = cur;
  }
  return prev[b.length];
}
/** "Did you mean": headwords a letter or two away from a query that found nothing (a typo, a missing letter). */
export function didYouMean(raw: string, limit = 3): { head: string; slug: string; lang: "pck" | "en" }[] {
  const q = fold(raw.slice(0, MAX_Q));
  if (q.length < 3) return [];
  if (!heads) {
    const seen = new Set<string>();
    heads = [];
    for (const g of idx().groups.values()) { const f = fold(g.head); const k = `${g.lang}|${f}`; if (f && !seen.has(k)) { seen.add(k); heads.push({ f, head: g.head, lang: g.lang }); } }
  }
  const max = q.length < 5 ? 1 : 2;
  const found: { d: number; h: (typeof heads)[number] }[] = [];
  for (const h of heads) { const d = within(q, h.f, max); if (d <= max) found.push({ d, h }); }
  // Closest first; then the same length as what was typed (a swap or a wrong letter), then shorter words.
  found.sort((a, b) => a.d - b.d || Math.abs(a.h.f.length - q.length) - Math.abs(b.h.f.length - q.length) || a.h.f.length - b.h.f.length);
  const out: { head: string; slug: string; lang: "pck" | "en" }[] = [], seen = new Set<string>();
  for (const { h } of found) { if (seen.has(h.f)) continue; seen.add(h.f); out.push({ head: h.head, slug: slugOf(h.head), lang: h.lang }); if (out.length >= limit) break; }
  return out;
}

/** The other way round: words whose meaning is exactly this word ("water" → Tui, Tuisik). */
export function wordsMeaning(slug: string, limit = 12): Word[] {
  const q = slug.replace(/-/g, " ");
  const { rows, groups } = idx();
  const keys = new Set<string>();
  rows.forEach((row) => { if (row.other.includes(q)) keys.add(row.key); });
  return [...keys].slice(0, limit).map((k) => toWord(groups.get(k)!));
}

type GlossaryRow = { paite: string; english: string; note: string | null; by: string | null };
// Every dictionary view and search reads the whole glossary: keep it in the isolate for 5 minutes
// (D1 bills rows read; 9 Dec 2026). Reviewer actions in this isolate call forgetGlossaryCache().
const GLOSSARY_TTL = 5 * 60_000;
let glossaryCache: { at: number; db: unknown; rows: GlossaryRow[] } | null = null;
/** Forget the cached glossary list (tests, and code that changes glossary rows). */
export function forgetGlossaryCache(): void { glossaryCache = null; }

/** Community glossary words matching the query (shown on the site, not hidden). */
export async function searchGlossary(env: Env, q: string, exact = false): Promise<(Word & { rank: number })[]> {
  const now = Date.now();
  let results: GlossaryRow[];
  if (glossaryCache && glossaryCache.db === env.DB && now - glossaryCache.at < GLOSSARY_TTL) results = glossaryCache.rows;
  else {
    results = (await env.DB.prepare("SELECT paite, english, note, contributor_name AS by FROM glossary WHERE hidden = 0 ORDER BY id DESC LIMIT 5000").all<GlossaryRow>()).results;
    glossaryCache = { at: now, db: env.DB, rows: results };
  }
  const out: (Word & { rank: number })[] = [];
  for (const r of results) {
    const s = Math.min(...[best(parts(r.paite), q), best(parts(r.english), q)].map((x) => (x < 0 || (exact && x > 0) ? 99 : x * 2)));
    if (s < 99) out.push({ head: r.paite, lang: "pck", slug: slugOf(r.paite), senses: [{ text: r.english, type: null }], from: "glossary", note: r.note && hideContacts(r.note), by: r.by, rank: s });
  }
  return out.sort((a, b) => a.rank - b.rank).slice(0, 10);
}

type VerifiedRow = { direction: string | null; english: string; paite_prompt: string | null; answer: string };
// The verified sentences change a few times a day, while dictionary pages are read thousands of times (crawlers
// included): keep the list in the isolate for a few minutes instead of reading it from D1 on every search
// (D1 bills rows read; 8 Dec 2026). A test or a new isolate starts empty.
const VERIFIED_TTL = 5 * 60_000;
let verifiedCache: { at: number; db: unknown; rows: VerifiedRow[] } | null = null;
/** Forget the cached list (tests, after they change sentences). */
export function forgetVerifiedCache(): void { verifiedCache = null; }
async function verifiedForSearch(env: Env): Promise<VerifiedRow[]> {
  const now = Date.now();
  if (verifiedCache && verifiedCache.db === env.DB && now - verifiedCache.at < VERIFIED_TTL) return verifiedCache.rows;
  // A sentence asked in Paite (pai2en) keeps its Paite in paite_prompt and the checked English as the answer.
  const { results } = await env.DB.prepare(
    `SELECT s.direction, s.english, s.paite_prompt, ${finalPaite("a")} AS answer FROM sentences s
     JOIN answers a ON a.id = (SELECT r.accepted_answer_id FROM reviews r WHERE r.sentence_id = s.id AND r.undone_at IS NULL AND r.accepted_answer_id IS NOT NULL ORDER BY r.id DESC LIMIT 1)
     WHERE s.status = 'verified' ORDER BY s.id DESC LIMIT 5000`,
  ).all<VerifiedRow>();
  verifiedCache = { at: now, db: env.DB, rows: results };
  return results;
}

/** Verified community sentences that use the word or phrase (every word of the query, the whole phrase first). */
export async function searchSentences(env: Env, q: string, limit = 6): Promise<Example[]> {
  const words = q.split(" ").filter(Boolean);
  if (!words.length) return [];
  const results = await verifiedForSearch(env);
  const out: { r: number; len: number; x: Example }[] = [];
  const re = new RegExp(`(^| )${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( |$)`);
  for (const s of results) {
    const x = s.direction === "pai2en" && s.paite_prompt ? { paite: s.paite_prompt, english: s.answer } : { paite: s.answer, english: s.english };
    if (!x.paite || !x.english) continue;
    const p = ` ${fold(x.paite)} `, e = ` ${fold(x.english)} `;
    const has = (t: string) => words.every((w) => t.includes(` ${w}`));
    let r = -1;
    if (re.test(p.trim()) || re.test(e.trim())) r = 0; // the whole word or phrase
    else if (has(p) || has(e)) r = 1; // every word, as the start of a word
    if (r >= 0) out.push({ r, len: x.paite.length, x });
  }
  out.sort((a, b) => a.r - b.r || a.len - b.len);
  return out.slice(0, limit).map((o) => ({ paite: hideContacts(o.x.paite), english: hideContacts(o.x.english) }));
}

let englishWords: Set<string> | null = null;
/** Whether every word of a query is an English word the dictionary uses (to offer it as English when missing). */
export function looksEnglish(q: string): boolean {
  if (!englishWords) {
    englishWords = new Set();
    for (const [, english, , h] of ENTRIES) if (h === "e") for (const w of fold(english).split(" ")) englishWords.add(w);
  }
  const ws = fold(q).split(" ").filter(Boolean);
  return ws.length > 0 && ws.every((w) => englishWords!.has(w));
}

/** Everything the search shows for a query: words (dictionary and community) and sentences. */
export async function searchAll(env: Env, q: string): Promise<{ words: Word[]; sentences: Example[] }> {
  const f = fold(q.slice(0, MAX_Q));
  if (!f) return { words: [], sentences: [] };
  // Reviewers' corrections are laid over the bundled entries; an edited entry is also found by its new wording.
  const edits = await loadEdits(env).catch(() => new Map<string, Edit>());
  const found = searchDictionary(f);
  const dict = [...applyEdits(found, edits), ...matchEdits(edits, f, new Set(found.map((w) => w.key!)))];
  const gloss = await searchGlossary(env, f).catch(() => []);
  // A community word already in the dictionary with the same meaning is shown once.
  const have = new Set(dict.flatMap((w) => w.senses.map((s) => (w.lang === "pck" ? `${fold(w.head)}|${fold(s.text)}` : `${fold(s.text)}|${fold(w.head)}`))));
  const words = [...dict, ...gloss.filter((g) => !have.has(`${fold(g.head)}|${fold(g.senses[0].text)}`))]
    .sort((a, b) => a.rank - b.rank)
    .slice(0, LIMIT)
    .map(({ rank: _r, ...w }) => w);
  const sentences = await searchSentences(env, f).catch(() => []);
  return { words, sentences };
}

/** A search that found no word is remembered (the folded query and how often), for reviewers to add. */
export async function recordMiss(env: Env, q: string, now: number): Promise<void> {
  const f = fold(q.slice(0, MAX_Q));
  if (f.length < 2 || f.length > 60 || !/\p{L}/u.test(f)) return;
  await env.DB.prepare(
    `INSERT INTO dictionary_misses (q, shown, count, first_at, last_at) VALUES (?1, ?2, 1, ?3, ?3)
     ON CONFLICT (q) DO UPDATE SET count = count + 1, last_at = ?3, shown = excluded.shown`,
  ).bind(f, q.trim().slice(0, MAX_Q), now).run();
}

/** GET /api/dictionary/all: the whole word list (reviewers' edits applied) for searching offline (public/dict.js). */
export async function dictionaryAll(env: Env, now: number): Promise<Response> {
  const edits = await loadEdits(env, now);
  const keyOf = (r: [string, string, string, string]) => `${r[3] === "p" ? "pck" : "en"}|${fold(r[3] === "p" ? r[0] : r[1])}`;
  const out: [string, string, string][] = [];
  for (const r of ENTRIES) if (!edits.has(keyOf(r))) out.push([r[0], r[1], r[2]]);
  for (const e of edits.values()) {
    if (e.hidden) continue;
    for (const s of e.senses) out.push(e.entry.startsWith("pck|") ? [e.head, s.text, s.type ?? ""] : [s.text, e.head, s.type ?? ""]);
  }
  let h = edits.size;
  for (const e of edits.values()) for (const c of JSON.stringify([e.entry, e.head, e.senses, e.hidden])) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const v = `${out.length.toString(36)}-${h.toString(36)}-${String((data as { source?: string }).source ?? "").length.toString(36)}`;
  return new Response(JSON.stringify({ v, entries: out }), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=86400" } });
}

/** GET /api/dictionary?q=…[&final=1]. "final" (Enter pressed, or the page opened with ?q=) records a miss. */
export async function dictionaryApi(req: Request, env: Env, now: number, ctx?: ExecutionContext): Promise<Response> {
  const u = new URL(req.url);
  const q = (u.searchParams.get("q") ?? "").trim().slice(0, MAX_Q);
  const { words, sentences } = await searchAll(env, q);
  for (const w of words) if (w.lang === "pck" && w.from === "dictionary") { const c = await clipFor(env, w.head); if (c) w.clip = c; }
  if (u.searchParams.get("final") === "1" && !words.length) {
    const p = recordMiss(env, q, now).catch(() => {});
    if (ctx) ctx.waitUntil(p); else await p;
  }
  const suggest = !words.length ? didYouMean(q) : [];
  return new Response(JSON.stringify({ q, words, sentences, english: !words.length && looksEnglish(q), suggest }), {
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": u.searchParams.has("final") ? "no-store" : "public, max-age=600" },
  });
}
