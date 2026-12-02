import { lookupWord, slugOf } from "./dictionary";
import data from "./word-of-day.json";

const IST_MS = 5.5 * 3600_000;
const DAY_MS = 86_400_000;

/** The IST calendar day (YYYY-MM-DD) of a timestamp. */
export const istDay = (now: number): string => new Date(now + IST_MS).toISOString().slice(0, 10);

// Everyone sees the same word all day; it changes at IST midnight.
export function wordOfDay(now: number): Response {
  const ist = now + IST_MS;
  const [paite, english, type] = data.words[Math.floor(ist / DAY_MS) % data.words.length];
  const date = new Date(ist).toISOString().slice(0, 10);
  // The word's page in the dictionary, when the dictionary has it as a headword.
  // ("Lian, Gol" → /dictionary/lian when "Lian" is a headword.)
  const slug = [paite, paite.split(/[,;/]/)[0]].map(slugOf).find((s) => s && lookupWord(s).length) ?? null;
  return new Response(JSON.stringify({ paite, english, type, date, slug }), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=600" } });
}
