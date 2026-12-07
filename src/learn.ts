import { FOOTER } from "./footer";
import { VERIFIED } from "./recordings";
import { json, type Env } from "./types";
import { dtop } from "./dtop";

// The daily lesson. Only verified pairs; the same lesson for everyone at a level on a UTC day.
// normalise, oneOff, graceStreak and levelFor are mirrored in public/learn.js (plain browser JS).
export const BANDS: Record<number, [number, number]> = { 1: [2, 5], 2: [3, 8], 3: [5, 14] };
export const LESSON_SIZE = 5;

export const normalise = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "").replace(/\s+/g, " ").trim();
export const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
export const levelBand = (level: number) => BANDS[level] ?? BANDS[1];
/** A verified answer that lists alternatives ("X or Y", "X / Y", notes in brackets) is right for the corpus
    but cannot be rebuilt or typed as one sentence, so lessons leave it out. */
export const teachable = (paite: string) => !/\sor\s|\/|[()[\]]/i.test(paite);
/** 1 Listener, 2 Reader after 5 lessons, 3 Writer after 15. */
export const levelFor = (lessons: number) => (lessons >= 15 ? 3 : lessons >= 5 ? 2 : 1);

/** True when the two lines match after normalising, or differ by one letter (insert, delete or change). */
export function oneOff(a: string, b: string): boolean {
  a = normalise(a); b = normalise(b);
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  const [s, l] = a.length < b.length ? [a, b] : [b, a];
  return s.slice(i) === l.slice(i + 1);
}

const dayNo = (d: string) => Math.floor(Date.parse(d + "T00:00:00Z") / 86_400_000);
/** Days in a row with a finished lesson, ending today (or yesterday). One missed day in any 7 does not break it. */
export function graceStreak(days: string[], today: string): number {
  const done = new Set(days.map(dayNo));
  if (!done.size) return 0;
  const first = Math.min(...done);
  let d = dayNo(today), streak = 0, lastMiss = Infinity;
  if (!done.has(d)) d--;
  for (; d >= first; d--) {
    if (done.has(d)) { streak++; continue; }
    if (lastMiss - d < 7) break;
    lastMiss = d;
  }
  return streak;
}

export function seeded(seed: string): () => number {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) { h = Math.imul(h ^ seed.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
  let a = Math.imul(h ^ (h >>> 16), 2246822507) ^ Math.imul(h ^ (h >>> 13), 3266489909);
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export function shuffle<T>(xs: T[], rnd: () => number): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

type Pair = { sentenceId: number; paite: string; english: string; audio: number | null };
export type Item = { id: number; paite: string; english: string; audio: string | null; choices: string[]; answerIndex: number };

export function buildLesson(pairs: Pair[], date: string, level: number): Item[] {
  const rnd = seeded(`${date}:${level}`);
  const [lo, hi] = levelBand(level);
  const inBand = pairs.filter((p) => { const n = wordCount(p.paite); return n >= lo && n <= hi; });
  const withAudio = shuffle(inBand.filter((p) => p.audio), rnd);
  const plain = shuffle(inBand.filter((p) => !p.audio), rnd);
  const picked = [...withAudio.slice(0, 3), ...shuffle([...withAudio.slice(3), ...plain], rnd)].slice(0, LESSON_SIZE);
  const items: Item[] = [];
  for (const p of shuffle(picked, rnd)) {
    const key = p.english.toLowerCase(), n = wordCount(p.english);
    const others = pairs.filter((q) => q.english.toLowerCase() !== key);
    const seen = new Set<string>();
    const uniq = (xs: Pair[]) => xs.filter((q) => { const k = q.english.toLowerCase(); return seen.has(k) ? false : (seen.add(k), true); });
    const near = shuffle(uniq(others.filter((q) => Math.abs(wordCount(q.english) - n) <= 3)), rnd);
    const far = shuffle(uniq(others.filter((q) => Math.abs(wordCount(q.english) - n) > 3)), rnd);
    const wrong = [...near, ...far].slice(0, 2).map((q) => q.english);
    if (wrong.length < 2) continue;
    const choices = shuffle([p.english, ...wrong], rnd);
    items.push({ id: p.sentenceId, paite: p.paite, english: p.english, audio: p.audio ? `/audio/${p.audio}` : null, choices, answerIndex: choices.indexOf(p.english) });
  }
  return items;
}

export async function learnToday(req: Request, env: Env, now: number): Promise<Response> {
  const lv = Number(new URL(req.url).searchParams.get("level"));
  const level = lv === 2 || lv === 3 ? lv : 1;
  const date = new Date(now).toISOString().slice(0, 10);
  const { results } = await env.DB.prepare(
    `SELECT v.sentenceId, v.paite, v.english,
       (SELECT max(x.id) FROM recordings x WHERE x.sentence_id = v.sentenceId AND x.status = 'accepted') AS audio
     FROM (${VERIFIED}) v WHERE v.paite IS NOT NULL AND trim(v.paite) <> '' AND v.english IS NOT NULL AND trim(v.english) <> ''
     ORDER BY v.sentenceId, v.reviewId`,
  ).all<Pair>();
  const seen = new Set<number>();
  const pairs = results.filter((p) => teachable(p.paite) && !seen.has(p.sentenceId) && seen.add(p.sentenceId));
  return json({ date, level, items: buildLesson(pairs, date, level) }, 200, "public, max-age=300");
}

const STYLE = `<style>
.ln{max-width:640px;margin:0 auto;padding:8px 0 24px}
.ln h2{font:400 1.4rem/1.2 var(--display);margin:0 0 12px;outline:0}
.ln .ln-bar{display:flex;justify-content:space-between;gap:8px;align-items:center;color:var(--muted);font-size:.9rem;margin-bottom:10px}
.ln button.ln-b,.ln a.ln-b{display:block;width:100%;min-height:52px;margin:8px 0;padding:12px 16px;text-align:left;font:600 1rem/1.3 var(--body);color:inherit;background:var(--surface);border:1px solid var(--line);border-radius:14px;text-decoration:none;cursor:pointer}
.ln button.ln-go,.ln a.ln-go{background:var(--blue,#0b4bff);color:#fff;text-align:center}
.ln button.ln-b[aria-disabled=true]{opacity:.6}
.ln .ln-b.ln-ok,.ln .ln-ok{border-color:#1a7f37;background:rgba(26,127,55,.12)}
.ln .ln-b.ln-no,.ln .ln-no{border-color:#b45309;background:rgba(180,83,9,.1)}
.ln .ln-p{font:400 1.5rem/1.3 var(--display);margin:8px 0 12px}
.ln .ln-tiles{display:flex;flex-wrap:wrap;gap:8px;min-height:56px;padding:8px;margin:8px 0;border:1px dashed var(--line);border-radius:14px}
.ln .ln-tiles button{min-width:48px;min-height:48px;padding:8px 12px;font:600 1rem var(--body);border:1px solid var(--line);border-radius:12px;background:var(--surface);color:inherit}
.ln input[type=text]{width:100%;min-height:52px;padding:10px 14px;font:1.1rem var(--body);border:1px solid var(--line);border-radius:14px;background:var(--surface);color:inherit;box-sizing:border-box}
.ln .ln-fb{min-height:1.4em;margin:8px 0;font-weight:600}
.ln .ln-sel{margin:12px 0;color:var(--muted);font-size:.9rem}
.ln .ln-sel select{min-height:44px;font:inherit;margin-left:6px}
.ln ul.ln-l{list-style:none;margin:12px 0;padding:0}
.ln ul.ln-l li{padding:10px 0;border-top:1px solid var(--line)}
.ln .play{margin-left:0}
@media (prefers-reduced-motion:reduce){.ln *{animation:none!important;transition:none!important}}
</style>`;

export function renderLearn(): string {
  const desc = "A 3-minute Paite lesson every day, made from sentences people have checked. No sign-in.";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Learn · Paite Daily</title>
<meta name="theme-color" content="#f5f1e8">
<meta name="description" content="${desc}">
<link rel="canonical" href="https://paite.lamkalabs.com/learn">
<meta property="og:site_name" content="Paite Daily">
<meta property="og:type" content="website">
<meta property="og:locale" content="en_IN">
<meta property="og:url" content="https://paite.lamkalabs.com/learn">
<meta property="og:title" content="Learn · Paite Daily">
<meta property="og:description" content="${desc}">
<meta property="og:image" content="https://paite.lamkalabs.com/og.png?v=4">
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
${STYLE}
</head>
<body class="cp blue">
${dtop("learn")}
<header class="hero"><div class="hero-nav"><a class="back" href="/" data-back><span aria-hidden="true">&larr;</span> Back</a></div><h1>Learn</h1><p>3 minutes of Paite a day, from sentences people have checked. Your progress stays on this phone.</p></header>
<main class="gl">
<div class="ln" id="learn" aria-live="polite"><p class="empty">Loading today's lesson...</p></div>
<noscript><p class="empty">The lesson needs JavaScript.</p></noscript>
${FOOTER}
</main>
<script src="/play.js"></script>
<script src="/learn.js"></script>
<script src="/back.js"></script>
<script src="/pwa.js"></script>
<script src="/track.js"></script>
</body></html>`;
}
