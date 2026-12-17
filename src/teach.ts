import { key } from "./chat";
import { esc } from "./contributors";
import { dtop } from "./dtop";
import { FOOTER } from "./footer";
import { finalPaite } from "./final";
import { plainMarks } from "./marks";
import { hideContacts } from "./privacy";
import { commonWords } from "./readers";
import { PACKS } from "./say";
import { paiteWords } from "./spelling";
import { cap, normaliseEnglish } from "./text";
import type { Env } from "./types";

// Teaching packs (plans/055-teaching-packs.md): printable A4 pages. The AI writes no Paite. The topic lists below are
// English only; every Paite word or line comes from checked data (glossary rows, verified sentence pairs, published
// songs and writings that carry an open licence). Built packs are kept in this isolate for an hour and in the Cache API
// for a day; the lookups are indexed (glossary_by_english, glossary_unique, sentences.english_key, reviews_by_sentence,
// song_lines_song, songs_status, reader_levels_level).

const SITE = "https://paite.lamkalabs.com";
const HOUR = 3_600_000;
const CACHE_VERSION = "1";
export const MIN_WORDS = 8, MIN_SHEET = 10, MIN_LINES = 4, MAX_ROWS = 40, CARDS_PER_PAGE = 8, READER_WORDS = 220, MAX_READERS = 12;
export const CREDIT = "Paite from Paite Daily (paite.lamkalabs.com), checked by Paite speakers. Free to print and share. CC BY 4.0, Paite Daily contributors.";

/** English word lists, written by us. Keep each under 45 words (a lookup binds two names per word; D1 allows 100). */
export const TOPICS: { id: string; title: string; words: string[] }[] = [
  { id: "family", title: "Family", words: ["family", "father", "mother", "parents", "son", "daughter", "child", "children", "baby", "brother", "sister", "grandfather", "grandmother", "grandchild", "uncle", "aunt", "cousin", "husband", "wife", "man", "woman", "boy", "girl", "friend", "neighbour", "relative", "elder", "twin", "orphan", "widow", "bride", "groom"] },
  { id: "numbers", title: "Numbers 1-20", words: ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"] },
  { id: "days-months", title: "Days and months", words: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] },
  { id: "colours", title: "Colours", words: ["red", "blue", "green", "yellow", "white", "black", "brown", "orange", "purple", "pink", "grey", "gold", "silver", "dark", "light", "colour"] },
  { id: "body", title: "The body", words: ["head", "hair", "face", "eye", "ear", "nose", "mouth", "tooth", "tongue", "lip", "neck", "shoulder", "arm", "elbow", "hand", "finger", "thumb", "nail", "chest", "back", "stomach", "leg", "knee", "foot", "toe", "skin", "bone", "blood", "heart", "brain", "voice", "body"] },
  { id: "food-drink", title: "Food and drink", words: ["food", "rice", "water", "tea", "milk", "meat", "fish", "egg", "chicken", "pork", "beef", "vegetable", "potato", "onion", "garlic", "ginger", "chilli", "salt", "sugar", "oil", "bread", "fruit", "banana", "orange", "mango", "pineapple", "apple", "honey", "soup", "breakfast", "lunch", "dinner", "bamboo shoot", "cooking"] },
  { id: "animals", title: "Animals", words: ["animal", "dog", "cat", "cow", "buffalo", "pig", "goat", "horse", "chicken", "duck", "bird", "fish", "snake", "frog", "monkey", "tiger", "bear", "elephant", "deer", "rat", "mouse", "squirrel", "bee", "butterfly", "ant", "spider", "mosquito", "owl", "eagle", "wolf", "fox", "rabbit"] },
  { id: "home", title: "Home", words: ["house", "home", "room", "door", "window", "roof", "floor", "wall", "kitchen", "bed", "table", "chair", "fire", "lamp", "light", "clothes", "blanket", "mat", "basket", "pot", "plate", "cup", "spoon", "knife", "broom", "key", "village", "yard", "garden", "fence", "bathroom", "market"] },
  { id: "nature-weather", title: "Nature and weather", words: ["sun", "moon", "star", "sky", "cloud", "rain", "wind", "storm", "thunder", "lightning", "snow", "fog", "cold", "hot", "river", "stream", "lake", "waterfall", "mountain", "hill", "valley", "forest", "tree", "leaf", "flower", "grass", "stone", "soil", "road", "fire", "season", "spring", "summer", "winter"] },
  { id: "church", title: "Church", words: ["church", "God", "Jesus", "prayer", "pray", "sing", "song", "Bible", "pastor", "choir", "worship", "praise", "blessing", "faith", "hope", "love", "forgiveness", "heaven", "angel", "sin", "grace", "Sunday school", "offering", "hymn", "amen", "baptism", "Christmas", "Easter", "cross", "priest"] },
  { id: "school", title: "School", words: ["school", "teacher", "student", "pupil", "class", "lesson", "book", "pen", "pencil", "paper", "notebook", "bag", "desk", "blackboard", "read", "write", "learn", "teach", "count", "draw", "question", "answer", "test", "exam", "homework", "language", "letter", "word", "sentence", "story", "play", "holiday"] },
  { id: "greetings", title: "Greetings", words: ["hello", "goodbye", "good morning", "good evening", "good night", "welcome", "thank you", "please", "sorry", "yes", "no", "how are you", "I am fine", "see you again", "take care", "congratulations", "happy birthday", "God bless you", "excuse me", "you are welcome"] },
];

const topic = (id: string) => TOPICS.find((t) => t.id === id);
export type Pairing = { en: string; paite: string };

// ---------------------------------------------------------------------------------------------------- the one-hour memory

const mem = new Map<string, { at: number; v: unknown }>();
let epoch = 0;
/** Forget everything kept in this isolate, and make earlier Cache API copies unreachable (tests, content changes). */
export const clearTeachCache = () => { mem.clear(); epoch++; };
async function memo<T>(k: string, now: number, make: () => Promise<T>): Promise<T> {
  const h = mem.get(k);
  if (h && now - h.at < HOUR) return h.v as T;
  const v = await make();
  mem.set(k, { at: now, v });
  return v;
}

// ---------------------------------------------------------------------------------------------------- data

/** Glossary rows whose English is one of the given names (?1.. as lower-case words, then "to " + word). One indexed read per name. */
export const GLOSS_EN_SQL = (n: number) => `SELECT id, paite, english FROM glossary WHERE lower(english) IN (${Array.from({ length: n }, (_, i) => `?${i + 1}`).join(",")}) AND hidden = 0 ORDER BY id`;
/** Glossary rows for Paite words (lower-case). */
export const GLOSS_PAITE_SQL = (n: number) => `SELECT id, paite, english FROM glossary WHERE lower(paite) IN (${Array.from({ length: n }, (_, i) => `?${i + 1}`).join(",")}) AND hidden = 0 ORDER BY id`;
/** The checked Paite of the pack's English lines (?1.. are english_key values). */
export const PHRASE_SQL = (n: number) => `SELECT s.english_key AS k, s.english, ${finalPaite("a")} AS paite FROM sentences s
  JOIN answers a ON a.id = (SELECT r.accepted_answer_id FROM reviews r WHERE r.sentence_id = s.id AND r.undone_at IS NULL AND r.accepted_answer_id IS NOT NULL ORDER BY r.id DESC LIMIT 1)
  WHERE s.english_key IN (${Array.from({ length: n }, (_, i) => `?${i + 1}`).join(",")}) AND s.status = 'verified'`;
/** Easy texts: published writings with an open licence, in Paite, short. Books and elders' recordings are not here. */
export const READER_SQL = `SELECT l.ref_id AS id, l.title, l.author, l.words, l.sub, w.slug, w.body FROM reader_levels l CROSS JOIN writings w ON w.id = l.ref_id
  WHERE l.kind = 'writing' AND l.level IN (1, 2) AND l.words <= ${READER_WORDS} AND w.status = 'published' AND w.licence = 'CC-BY-4.0' AND w.lang IN ('pck', 'mixed') AND w.slug IS NOT NULL
  ORDER BY l.level, l.words, l.ref_id LIMIT 40`;
/** Songs shared under CC BY 4.0 (a song shown only with permission is left out). */
export const SONG_SQL = "SELECT id, slug, title, title_en, lyricist, composer, singer, source, rights_holder FROM songs WHERE status = 'published' AND open_data = 1 ORDER BY title COLLATE NOCASE LIMIT 60";
export const SONG_LINES_SQL = "SELECT part, paite, english, status FROM song_lines WHERE song_id = ?1 ORDER BY n";

const GLOSS_MAX_PAITE = 40;
/** Matched pairs for topics. A word with no glossary row is left out; a Paite word is used once. */
async function topicPairs(env: Env, ids: string[], now: number): Promise<Map<string, Pairing[]>> {
  const need = ids.filter((id) => !mem.has(`topic:${id}`) || now - mem.get(`topic:${id}`)!.at >= HOUR);
  if (need.length) {
    const ts = need.map((id) => topic(id)!);
    const rs = await env.DB.batch<{ id: number; paite: string; english: string }>(ts.map((t) => {
      const names = t.words.map((w) => w.toLowerCase());
      return env.DB.prepare(GLOSS_EN_SQL(names.length * 2)).bind(...names, ...names.map((w) => `to ${w}`));
    }));
    ts.forEach((t, i) => {
      const rows = rs[i]!.results.map((r) => ({ ...r, e: r.english.trim().toLowerCase() }));
      const used = new Set<string>(), out: Pairing[] = [];
      for (const w of t.words) {
        const lw = w.toLowerCase();
        const row = rows.find((r) => r.e === lw && r.paite.trim().length <= GLOSS_MAX_PAITE) ?? rows.find((r) => r.e === `to ${lw}` && r.paite.trim().length <= GLOSS_MAX_PAITE);
        const p = row && hideContacts(cap(row.paite.trim()));
        if (!p || used.has(p.toLowerCase())) continue;
        used.add(p.toLowerCase());
        out.push({ en: w, paite: p });
      }
      mem.set(`topic:${t.id}`, { at: now, v: out });
    });
  }
  return new Map(ids.map((id) => [id, mem.get(`topic:${id}`)!.v as Pairing[]]));
}

/** Phrase packs: the lines that have checked Paite, same rules as /say (no untranslated copies, no either/or). */
async function phraseLines(env: Env, now: number): Promise<Map<string, Pairing[]>> {
  return memo("phrases", now, async () => {
    const keys = PACKS.flatMap((p) => p.phrases.map(normaliseEnglish));
    const { results } = await env.DB.prepare(PHRASE_SQL(keys.length)).bind(...keys).all<{ k: string; english: string; paite: string }>();
    const have = new Map(results.map((r) => [r.k, r]));
    return new Map(PACKS.map((p) => [p.id, p.phrases.flatMap((en) => {
      const r = have.get(normaliseEnglish(en));
      const paite = r?.paite?.trim();
      if (!r || !paite || key(paite) === key(en) || paite.includes("/") || (paite.match(/\?/g) ?? []).length > 1) return [];
      return [{ en, paite: hideContacts(cap(paite)) }];
    })]));
  });
}

type Reader = { id: number; title: string; author: string; slug: string; poem: boolean; text: string };
/** Rough rows a text takes on the page (about 66 characters to a line). */
const rowsOf = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean).reduce((n, l) => n + Math.ceil(l.length / 66), 0);
async function readers(env: Env, now: number): Promise<Reader[]> {
  return memo("readers", now, async () => {
    const { results } = await env.DB.prepare(READER_SQL).all<{ id: number; title: string; author: string; words: number; sub: string; slug: string; body: string }>();
    return results.map((r) => ({ id: r.id, title: r.title, author: r.author, slug: r.slug, poem: r.sub === "poem", text: hideContacts(plainMarks(r.body)).trim() }))
      .filter((r) => r.text && rowsOf(r.text) <= 22).slice(0, MAX_READERS);
  });
}

type SongLine = { part: string; paite: string; english: string };
type Song = { id: number; title: string; title_en: string | null; lyricist: string | null; composer: string | null; singer: string | null; source: string | null; rights_holder: string; lines: SongLine[] };
async function songs(env: Env, now: number): Promise<Song[]> {
  return memo("songs", now, async () => {
    const { results } = await env.DB.prepare(SONG_SQL).all<Omit<Song, "lines"> & { slug: string }>();
    if (!results.length) return [];
    const ls = await env.DB.batch<{ part: string; paite: string; english: string | null; status: string }>(results.map((s) => env.DB.prepare(SONG_LINES_SQL).bind(s.id)));
    return results.flatMap((s, i) => {
      const rows = ls[i]!.results;
      // Every line must have English a reviewer approved.
      if (!rows.length || rows.some((l) => l.status !== "approved" || !l.english?.trim())) return [];
      return [{ ...s, lines: rows.map((l) => ({ part: l.part, paite: l.paite, english: l.english!.trim() })) }];
    });
  });
}

// ---------------------------------------------------------------------------------------------------- the listing

type Entry = { href: string; title: string; n: string };
type Index = { words: Entry[]; cards: Entry[]; sheets: Entry[]; phrases: Entry[]; readers: Entry[]; songs: Entry[] };
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

async function index(env: Env, now: number): Promise<Index> {
  return memo("index", now, async () => {
    const tp = await topicPairs(env, TOPICS.map((t) => t.id), now);
    const listed = TOPICS.filter((t) => tp.get(t.id)!.length >= MIN_WORDS);
    const ph = await phraseLines(env, now);
    return {
      words: listed.map((t) => ({ href: `/teach/words/${t.id}`, title: t.title, n: count(Math.min(MAX_ROWS, tp.get(t.id)!.length), "word") })),
      cards: listed.map((t) => ({ href: `/teach/cards/${t.id}`, title: t.title, n: count(Math.min(MAX_ROWS, tp.get(t.id)!.length), "card") })),
      sheets: TOPICS.filter((t) => tp.get(t.id)!.length >= MIN_SHEET).map((t) => ({ href: `/teach/sheet/${t.id}`, title: t.title, n: "3 pages" })),
      phrases: PACKS.filter((p) => ph.get(p.id)!.length >= MIN_LINES).map((p) => ({ href: `/teach/phrases/${p.id}`, title: p.title, n: count(ph.get(p.id)!.length, "line") })),
      readers: (await readers(env, now)).map((r) => ({ href: `/teach/reader/writing-${r.id}`, title: r.title, n: r.author })),
      songs: (await songs(env, now)).map((s) => ({ href: `/teach/song/${s.id}`, title: s.title, n: count(s.lines.length, "line") })),
    };
  });
}

// ---------------------------------------------------------------------------------------------------- sheets

/** Deterministic shuffle: the same topic always gives the same order. */
export function shuffled<T>(xs: T[], seed: string): T[] {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  const rnd = () => { h = (h + 0x6d2b79f5) | 0; let t = Math.imul(h ^ (h >>> 15), 1 | h); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j]!, a[i]!]; }
  // Never hand back the answer order itself.
  return a.length > 1 && a.every((x, i) => x === xs[i]) ? [...a.slice(1), a[0]!] : a;
}

const foot = (title: string, credit = "", where = "paite.lamkalabs.com/teach") => `${credit ? `<p class="tp-credit">${credit}</p>` : ""}<footer class="tp-foot"><span>${esc(title)}</span><span>${where}</span></footer>`;
export const head = (title: string, inst: string, by = "") => `<header class="tp-head"><p class="tp-mark">PAITE DAILY · TEACHING PACK</p><h2 class="tp-title">${esc(title)}</h2><hr class="tp-rule">${by ? `<p class="tp-by">${esc(by)}</p>` : ""}<p class="tp-inst">${esc(inst)}</p></header>`;
export const sub = (title: string, inst: string) => `<header class="tp-head tp-sub"><h3 class="tp-h3">${esc(title)}</h3><p class="tp-inst">${esc(inst)}</p></header>`;
export const sheet = (inner: string, title: string, credit = "", cls = "", where?: string) => `<div class="tp-wrap"><section class="tp-sheet${cls ? ` ${cls}` : ""}" aria-label="${esc(title)}"><div class="tp-body">${inner}</div>${foot(title, credit, where)}</section></div>`;
const CREDIT_HTML = esc(CREDIT);
type Built = { title: string; sheets: string[] };

const INST = "Read each word aloud, then cover the English and say it again.";

function wordsPack(t: { id: string; title: string }, ps: Pairing[]): Built {
  const rows = ps.slice(0, MAX_ROWS), rh = Math.min(4.4, Math.floor(1160 / rows.length) / 10);
  const table = `<table class="tp-t" style="--rh:${rh}"><thead><tr><th scope="col">English</th><th scope="col">Paite</th></tr></thead><tbody>${rows.map((p) => `<tr><td>${esc(p.en)}</td><td lang="pck">${esc(p.paite)}</td></tr>`).join("")}</tbody></table>`;
  return { title: t.title, sheets: [sheet(head(t.title, INST) + table, `${t.title}: word list`, CREDIT_HTML)] };
}

function cardsPack(t: { id: string; title: string }, ps: Pairing[]): Built {
  const rows = ps.slice(0, MAX_ROWS), pages: Pairing[][] = [];
  for (let i = 0; i < rows.length; i += CARDS_PER_PAGE) pages.push(rows.slice(i, i + CARDS_PER_PAGE));
  const card = (p: Pairing | undefined) => p ? `<div class="tp-card"><small>${esc(p.en)}</small><b lang="pck" class="${p.paite.length > 24 ? "tp-s3" : p.paite.length > 12 ? "tp-s2" : "tp-s1"}">${esc(p.paite)}</b></div>` : '<div class="tp-card"></div>';
  const title = `${t.title}: flashcards`;
  return { title: t.title, sheets: pages.map((pg, i) => sheet(`<div class="tp-cards">${Array.from({ length: CARDS_PER_PAGE }, (_, k) => card(pg[k])).join("")}</div>`, title, i === pages.length - 1 ? CREDIT_HTML : "", "tp-cardsheet")) };
}

function worksheetPack(t: { id: string; title: string }, ps: Pairing[]): Built {
  const ws = ps.slice(0, 10), order = shuffled(ws.map((_, i) => i), `sheet:${t.id}`);
  const letter = (i: number) => String.fromCharCode(65 + i);
  const title = `${t.title}: worksheet`;
  const match = `<table class="tp-t tp-match" style="--rh:5.2"><tbody>${ws.map((p, i) => `<tr><td class="tp-n">${i + 1}</td><td>${esc(p.en)}</td><td class="tp-blank"></td><td class="tp-n">${letter(i)}</td><td lang="pck">${esc(ws[order[i]!]!.paite)}</td></tr>`).join("")}</tbody></table>`;
  const write = `<table class="tp-t tp-write" style="--rh:7.4"><tbody>${ws.map((p, i) => `<tr><td class="tp-n">${i + 1}</td><td>${esc(p.en)}</td><td class="tp-line"></td></tr>`).join("")}</tbody></table>`;
  const key1 = ws.map((p, i) => `<li><span class="tp-n">${i + 1}</span>${letter(order.indexOf(i))}<small>${esc(p.en)} · <span lang="pck">${esc(p.paite)}</span></small></li>`).join("");
  const key2 = ws.map((p, i) => `<li><span class="tp-n">${i + 1}</span><span lang="pck">${esc(p.paite)}</span><small>${esc(p.en)}</small></li>`).join("");
  return { title, sheets: [
    sheet(head(`${t.title}: match the words`, "Write the letter of the Paite word that matches each English word.") + match, title),
    sheet(sub("Write the Paite word", "Write the Paite for each English word. Then check the answer key.") + write, title),
    sheet(sub("Answer key", "Match the words, then write the Paite word.") + `<div class="tp-keys"><div><h4 class="tp-h4">Match the words</h4><ul class="tp-key">${key1}</ul></div><div><h4 class="tp-h4">Write the Paite word</h4><ul class="tp-key">${key2}</ul></div></div>`, title, CREDIT_HTML),
  ] };
}

function phrasesPack(p: { title: string }, ls: Pairing[]): Built {
  const title = `${p.title}: phrases`;
  return { title: p.title, sheets: [sheet(head(title, "Say each line aloud in English, then in Paite.") + `<div class="tp-ph">${ls.map((l) => `<div class="tp-line2"><p>${esc(l.en)}</p><b lang="pck">${esc(l.paite)}</b></div>`).join("")}</div>`, title, CREDIT_HTML)] };
}

async function readerPack(env: Env, r: Reader, now: number): Promise<Built> {
  const cands = [...new Set(paiteWords(r.text))].filter((w) => w.length >= 4);
  let know: Pairing[] = [];
  if (cands.length) {
    const common = await commonWords(env, now);
    const rare = cands.filter((w) => !common.has(w)).slice(0, 30);
    if (rare.length) {
      const { results } = await env.DB.prepare(GLOSS_PAITE_SQL(rare.length)).bind(...rare).all<{ paite: string; english: string }>();
      const by = new Map<string, string>();
      for (const g of results) { const k = g.paite.trim().toLowerCase(); if (!by.has(k) && g.english.trim()) by.set(k, g.english.trim()); }
      know = rare.filter((w) => by.has(w)).slice(0, 8).map((w) => ({ en: cap(hideContacts(by.get(w)!)), paite: w }));
    }
  }
  const paras = r.text.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => `<p>${esc(l)}</p>`).join("");
  const words = know.length ? `<div class="tp-know"><h4 class="tp-h4">Words to know</h4><ul>${know.map((k) => `<li><b lang="pck">${esc(k.paite)}</b><span>${esc(k.en)}</span></li>`).join("")}</ul></div>` : "";
  const credit = `${esc(`Text: ${r.author}, “${r.title}” (paite.lamkalabs.com/writings/${r.slug}). Shared under CC BY 4.0.`)} ${CREDIT_HTML}`;
  return { title: r.title, sheets: [sheet(head(r.title, "Read it aloud, then talk about it.", `By ${r.author}`) + `<div class="tp-text${r.poem ? " tp-poem" : ""}" lang="pck">${paras}</div>${words}`, r.title, credit)] };
}

const SONG_FIRST = 14, SONG_REST = 18;
function songPack(s: Song): Built {
  const by = [s.lyricist && `Lyrics: ${s.lyricist}`, s.composer && `Music: ${s.composer}`, s.singer && `Sung by ${s.singer}`].filter(Boolean).join(" · ");
  const pages: string[][] = [[]];
  let last = "", used = 0;
  for (const l of s.lines) {
    let need = l.part !== last ? 2 : 1;
    if (used + need > (pages.length === 1 ? SONG_FIRST : SONG_REST)) { pages.push([]); used = 0; last = ""; need = 2; }
    const page = pages[pages.length - 1]!;
    if (l.part !== last) page.push(`<h3 class="tp-part">${esc(l.part)}</h3>`);
    page.push(`<p class="tp-sl"><span lang="pck">${esc(l.paite)}</span><i>${esc(l.english)}</i></p>`);
    last = l.part; used += need;
  }
  const credit = `${esc(`${by ? `${by}. ` : ""}${s.source ? `Source: ${s.source}. ` : ""}Lyrics and English shared under CC BY 4.0, with permission of ${s.rights_holder}.`)} ${CREDIT_HTML}`;
  const title = s.title;
  return { title, sheets: pages.map((pg, i) => sheet((i === 0 ? head(title, "Sing or read each line, then read the English under it.", s.title_en ?? "") : sub(title, "Continued.")) + pg.join(""), title, i === pages.length - 1 ? credit : "")) };
}

// ---------------------------------------------------------------------------------------------------- pages

export function shell(title: string, desc: string, path: string, h1: string, lead: string, back: [string, string], main: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)} · Paite Daily</title>
<meta name="theme-color" content="#f5f1e8">
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${SITE}${path}">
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
<link rel="stylesheet" href="/learn.css">
<link rel="stylesheet" href="/teach.css">
</head>
<body class="cp blue">
${dtop("teach")}
<header class="hero"><div class="hero-nav"><a class="back" href="${back[0]}"><span aria-hidden="true">&larr;</span> ${esc(back[1])}</a></div><h1>${esc(h1)}</h1><p>${esc(lead)}</p></header>
<main class="gl">
<div class="ln">${main}</div>
${FOOTER}
</main>
<script src="/teach.js"></script>
<script src="/pwa.js"></script>
<script src="/track.js"></script>
</body></html>`;
}

const SECTIONS: [keyof Index, string][] = [["words", "Word lists"], ["cards", "Flashcards"], ["sheets", "Worksheets"], ["phrases", "Phrase sheets"], ["readers", "Readers"], ["songs", "Songs"]];
function indexPage(ix: Index, rules = false): string {
  const secs = SECTIONS.filter(([k]) => ix[k].length).map(([k, h]) => `<section class="tp-sec" aria-labelledby="tp-${k}"><h2 class="dy-l" id="tp-${k}">${h}</h2><ul class="tp-list">${ix[k].map((e) => `<li><a href="${esc(e.href)}"><b>${esc(e.title)}</b><small>${esc(e.n)}</small></a></li>`).join("")}</ul></section>`).join("");
  const body = (secs || '<p class="empty">Packs will appear here as more words are checked.</p>') + '<p class="ln-read"><a href="/dictionary">Look up any word in the dictionary</a></p><p class="ln-read"><a href="/read">Read Paite: stories and poems by level</a></p>' + (rules ? '<p class="ln-read"><a href="/laigelhdan">Laigelhdan: how Paite is written</a></p>' : '');
  return shell("Teaching packs", "Free printable pages for schools, Sunday schools and families. Every Paite word was checked by a Paite speaker.", "/teach", "Teaching packs",
    "Free printable pages for schools, Sunday schools and families. Every Paite word was checked by a Paite speaker.", ["/learn", "Learn"], body);
}
function packPage(kind: string, id: string, b: Built): string {
  const path = `/teach/${kind}/${id}`;
  const bar = '<div class="tp-bar"><button type="button" class="ln-b ln-go" id="tp-print">Print or save as PDF</button><a class="ln-b" href="/teach">Back to packs</a></div>';
  return shell(`${b.title} · Teaching pack`, `A free printable Paite teaching pack: ${b.title}.`, path, b.title, "Print it on A4, or save it as a PDF.", ["/teach", "Teaching packs"], bar + b.sheets.join(""));
}

const KINDS = "words|cards|sheet|phrases|reader|song";
/** Build one pack's page, or null when there is no such pack (unknown name, or too little checked data). */
async function build(env: Env, kind: string, id: string, now: number): Promise<string | null> {
  let b: Built | null = null;
  if (kind === "words" || kind === "cards" || kind === "sheet") {
    const t = topic(id);
    if (!t) return null;
    const ps = (await topicPairs(env, [id], now)).get(id)!;
    if (ps.length < (kind === "sheet" ? MIN_SHEET : MIN_WORDS)) return null;
    b = kind === "words" ? wordsPack(t, ps) : kind === "cards" ? cardsPack(t, ps) : worksheetPack(t, ps);
    if (kind !== "words") b = { ...b, title: `${t.title}: ${kind === "cards" ? "flashcards" : "worksheet"}` };
  } else if (kind === "phrases") {
    const p = PACKS.find((x) => x.id === id);
    const ls = p && (await phraseLines(env, now)).get(id)!;
    if (!p || !ls || ls.length < MIN_LINES) return null;
    b = phrasesPack(p, ls);
  } else if (kind === "reader") {
    const m = /^writing-(\d{1,9})$/.exec(id);
    const r = m && (await readers(env, now)).find((x) => x.id === Number(m[1]));
    if (!r) return null;
    b = await readerPack(env, r, now);
  } else if (kind === "song") {
    const s = /^\d{1,9}$/.test(id) ? (await songs(env, now)).find((x) => x.id === Number(id)) : null;
    if (!s) return null;
    b = songPack(s);
  }
  return b ? packPage(kind, id, b) : null;
}

const html = (s: string, status = 200, cache = "public, max-age=3600") => new Response(s, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": cache } });
const notFound = () => html(shell("Pack not found", "This teaching pack is not available.", "/teach", "Teaching packs", "This pack is not available. Pick one from the list.", ["/teach", "Teaching packs"], '<p class="ln-read"><a href="/teach">See all teaching packs</a></p>'), 404, "no-store");

/** GET /teach and /teach/<words|cards|sheet|phrases|reader|song>/<id>. Null when not ours. */
export async function handleTeach(req: Request, env: Env, now: number, ctx?: ExecutionContext, hasRules?: () => Promise<boolean>): Promise<Response | null> {
  const { pathname } = new URL(req.url);
  if (req.method !== "GET") return null;
  if (pathname === "/teach" || pathname === "/teach/") return html(indexPage(await index(env, now), hasRules ? await hasRules() : false));
  const m = new RegExp(`^/teach/(${KINDS})/([a-z0-9-]{1,60})$`).exec(pathname);
  if (!m) return notFound();
  const [, kind, id] = m as unknown as [string, string, string];
  const mk = `page:${kind}/${id}`, h = mem.get(mk);
  if (h && now - h.at < HOUR) return h.v === null ? notFound() : html(h.v as string);
  const edge = typeof caches !== "undefined" ? (caches as unknown as { default: Cache }).default : null;
  const ck = new Request(`${SITE}/__teach/${CACHE_VERSION}.${epoch}${pathname}`);
  try {
    const hit = edge && (await edge.match(ck));
    if (hit) { const t = await hit.text(); mem.set(mk, { at: now, v: t }); return html(t); }
  } catch { /* no cache */ }
  const page = await build(env, kind, id, now);
  mem.set(mk, { at: now, v: page });
  if (page === null) return notFound();
  if (edge) {
    const put = edge.put(ck, new Response(page, { headers: { "cache-control": "public, max-age=86400" } })).catch(() => {});
    if (ctx) ctx.waitUntil(put); else await put;
  }
  return html(page);
}
