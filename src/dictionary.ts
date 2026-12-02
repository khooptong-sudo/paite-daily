import data from "./dictionary.json";
import type { Env } from "./types";

// The dictionary search on the Word of the Day panel: GET /api/dictionary?q=<word or phrase>.
// Searches both ways (Paite or English) in the "Paite English Dictionary" app's word list
// (src/dictionary.json, scripts/build-dictionary.mjs: [paite, english, type, head]) and in the community
// glossary (D1 glossary). Matching ignores case, accents and apostrophes, so "pan" finds "pa'n".

export type Hit = { paite: string; english: string; type: string | null; note: string | null; from: "dictionary" | "glossary" };

const MAX_Q = 80, LIMIT = 30;
/** A word or phrase for matching: lower case, no accents, no apostrophes or hyphens, single spaces. */
export const fold = (s: string): string =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/['’‘`ʼ\-]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** The words of one side of an entry: the whole text and each comma-separated part. */
const parts = (s: string): string[] => [fold(s), ...s.split(/[,;/]/).map(fold)].filter(Boolean);

const ENTRIES = data.entries as [string, string, string, string][];
type Row = { head: string[]; other: string[]; len: number };
let index: Row[] | null = null;
function rows(): Row[] {
  if (!index) index = ENTRIES.map(([paite, english, , h]) => {
    const p = parts(paite), e = parts(english), headword = h === "p" ? paite : english;
    return { head: h === "p" ? p : e, other: h === "p" ? e : p, len: headword.length };
  });
  return index;
}

/** How well a folded text matches the folded query: 0 exact, 1 starts with it, 2 a whole word in it, 3 inside it; -1 no match. */
function score(text: string, q: string): number {
  if (text === q) return 0;
  if (text.startsWith(q)) return 1;
  const at = text.indexOf(q);
  if (at < 0) return -1;
  return text[at - 1] === " " ? 2 : 3;
}
const best = (texts: string[], q: string) => texts.reduce((m, t) => { const s = score(t, q); return s >= 0 && (m < 0 || s < m) ? s : m; }, -1);

/** Rank: how well it matched, then a headword before a match inside a meaning, then the shorter headword. */
export function searchDictionary(raw: string, limit = LIMIT): (Hit & { rank: number })[] {
  const q = fold(raw.slice(0, MAX_Q));
  if (!q) return [];
  const found: { r: number; len: number; i: number }[] = [];
  rows().forEach((row, i) => {
    const h = best(row.head, q), o = best(row.other, q);
    if (h < 0 && o < 0) return;
    const r = Math.min(h >= 0 ? h * 2 : 99, o >= 0 ? o * 2 + 1 : 99);
    found.push({ r, len: row.len, i });
  });
  found.sort((a, b) => a.r - b.r || a.len - b.len || a.i - b.i);
  return found.slice(0, limit).map(({ r, i }) => {
    const [paite, english, type] = ENTRIES[i];
    return { paite, english, type: type || null, note: null, from: "dictionary" as const, rank: r };
  });
}

/** Community glossary words matching the query (shown on the site, not hidden). */
async function searchGlossary(env: Env, q: string): Promise<(Hit & { rank: number })[]> {
  const { results } = await env.DB.prepare("SELECT paite, english, note FROM glossary WHERE hidden = 0 ORDER BY id DESC LIMIT 5000").all<{ paite: string; english: string; note: string | null }>();
  const out: (Hit & { rank: number })[] = [];
  for (const r of results) {
    const s = Math.min(...[best(parts(r.paite), q), best(parts(r.english), q)].map((x) => (x < 0 ? 99 : x * 2)));
    if (s < 99) out.push({ paite: r.paite, english: r.english, type: null, note: r.note, from: "glossary", rank: s });
  }
  return out.sort((a, b) => a.rank - b.rank).slice(0, 10);
}

export async function dictionaryApi(req: Request, env: Env): Promise<Response> {
  const q = (new URL(req.url).searchParams.get("q") ?? "").trim().slice(0, MAX_Q);
  const head = { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=600" };
  const f = fold(q);
  if (!f) return new Response(JSON.stringify({ q, results: [] }), { headers: head });
  const dict = searchDictionary(q, 24);
  const gloss = await searchGlossary(env, f).catch(() => []);
  // A community word already in the dictionary with the same meaning is shown once.
  const have = new Set(dict.map((h) => `${fold(h.paite)}|${fold(h.english)}`));
  const results = [...dict, ...gloss.filter((h) => !have.has(`${fold(h.paite)}|${fold(h.english)}`))]
    .sort((a, b) => a.rank - b.rank)
    .slice(0, LIMIT)
    .map(({ rank: _r, ...h }) => h);
  return new Response(JSON.stringify({ q, results }), { headers: head });
}
