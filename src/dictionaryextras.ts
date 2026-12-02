import { fold } from "./dictionary";
import { LINK_HIDDEN } from "./glossary";
import type { Env } from "./types";

// What a dictionary word page (/dictionary/<word>, src/dictionarypage.ts) shows beyond the dictionary:
// recordings of verified sentences that say the word (there are no single-word recordings, so you hear it
// in a sentence), the community's same / opposite pairs, proverbs that use it, and Paite Wiki articles
// named after it. Matching is by whole word, ignoring case, accents and apostrophes ("pan" finds "pa'n").

/** Whether the folded word or phrase q appears in a text as whole words. */
export const hasWord = (text: string | null | undefined, q: string): boolean => !!text && ` ${fold(text)} `.includes(` ${q} `);

export type Clip = { id: number; paite: string; english: string; readBy: string | null };
export type Linked = { word: string; kind: "same" | "opposite" };
export type ProverbHit = { id: number; paite: string; english: string };
export type WikiHit = { slug: string; title: string };
export type Extras = { clips: Clip[]; links: Linked[]; proverbs: ProverbHit[]; wiki: WikiHit[] };

/** Accepted recordings whose sentence uses the word, shortest first (the word is easiest to pick out). */
export async function clipsWith(env: Env, q: string, limit = 3): Promise<Clip[]> {
  const { results } = await env.DB.prepare(
    `SELECT r.id, r.paite, s.english, nullif(trim(r.contributor_name), '') AS readBy FROM recordings r JOIN sentences s ON s.id = r.sentence_id
     WHERE r.status = 'accepted' ORDER BY r.id DESC LIMIT 3000`,
  ).all<Clip>();
  return results.filter((c) => hasWord(c.paite, q) || hasWord(c.english, q)).sort((a, b) => a.paite.length - b.paite.length).slice(0, limit);
}

/** Approved same / opposite pairs that have the word on either side: the other word of each. */
export async function linksFor(env: Env, q: string): Promise<Linked[]> {
  const { results } = await env.DB.prepare(`SELECT paite, other, kind FROM word_links l WHERE status = 'approved' AND NOT ${LINK_HIDDEN} ORDER BY id DESC LIMIT 5000`)
    .all<{ paite: string; other: string; kind: "same" | "opposite" }>();
  const out: Linked[] = [], seen = new Set<string>();
  for (const r of results) {
    const word = fold(r.paite) === q ? r.other : fold(r.other) === q ? r.paite : null;
    if (!word || seen.has(`${r.kind}|${fold(word)}`)) continue;
    seen.add(`${r.kind}|${fold(word)}`);
    out.push({ word, kind: r.kind });
  }
  return out;
}

/** Proverbs and idioms with both sides written that use the word. */
export async function proverbsWith(env: Env, q: string, limit = 4): Promise<ProverbHit[]> {
  const { results } = await env.DB.prepare("SELECT id, paite, english FROM proverbs WHERE status IN ('live', 'open') AND paite IS NOT NULL AND english IS NOT NULL ORDER BY id LIMIT 3000")
    .all<ProverbHit>();
  return results.filter((p) => hasWord(p.paite, q) || hasWord(p.english, q)).slice(0, limit);
}

/** Published Paite Wiki articles whose title has the word (only while the wiki is open to visitors). */
export async function wikiFor(env: Env, q: string, limit = 4): Promise<WikiHit[]> {
  if (env.WIKI_PUBLIC !== "1") return [];
  const { results } = await env.WIKI.prepare("SELECT slug, title FROM kb_articles WHERE status = 'published' ORDER BY id LIMIT 3000").all<WikiHit>();
  return results.filter((a) => hasWord(a.title, q)).slice(0, limit);
}

/** Everything extra for one word page; a source that fails is left out, never the page. */
export async function extrasFor(env: Env, q: string): Promise<Extras> {
  const safe = <T>(p: Promise<T[]>) => p.catch(() => [] as T[]);
  const [clips, links, proverbs, wiki] = await Promise.all([safe(clipsWith(env, q)), safe(linksFor(env, q)), safe(proverbsWith(env, q)), safe(wikiFor(env, q))]);
  return { clips, links, proverbs, wiki };
}
