import { fold, lookupWord, searchSentences, slugOf } from "./dictionary";
import { clipFor } from "./dictionaryextras";
import type { Env } from "./types";
import data from "./word-of-day.json";

const IST_MS = 5.5 * 3600_000;
const DAY_MS = 86_400_000;

/** The IST calendar day (YYYY-MM-DD) of a timestamp. */
export const istDay = (now: number): string => new Date(now + IST_MS).toISOString().slice(0, 10);

// Everyone sees the same word all day; it changes at IST midnight.
export async function wordOfDay(env: Env, now: number): Promise<Response> {
  const ist = now + IST_MS;
  const [paite, english, type] = data.words[Math.floor(ist / DAY_MS) % data.words.length];
  const date = new Date(ist).toISOString().slice(0, 10);
  // The word's page in the dictionary, when the dictionary has it as a headword.
  // ("Lian, Gol" → /dictionary/lian when "Lian" is a headword.)
  const slug = [paite, paite.split(/[,;/]/)[0]].map(slugOf).find((s) => s && lookupWord(s).length) ?? null;
  let senses: { text: string; type: string }[] = [{ text: english, type }];
  if (slug) {
    const seen = new Set<string>();
    const all: { text: string; type: string }[] = [];
    for (const w of lookupWord(slug)) for (const s of w.senses) {
      const k = `${s.type}|${s.text}`;
      if (!seen.has(k)) { seen.add(k); all.push({ text: s.text, type: s.type ?? "" }); }
    }
    if (all.length) senses = all.slice(0, 8);
  }
  let example: { paite: string; english: string } | null = null;
  try {
    // searchSentences compares folded (lower-case, accent-free) text, so the word is folded first.
    const [e] = await searchSentences(env, fold(paite.split(/[,;/]/)[0]), 1);
    if (e) example = { paite: e.paite, english: e.english };
  } catch { /* the word still shows without an example */ }
  const clip = (await clipFor(env, paite.split(/[,;/]/)[0])) ?? null;
  return new Response(JSON.stringify({ paite, english, type, date, slug, senses, example, clip }), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=600" } });
}
