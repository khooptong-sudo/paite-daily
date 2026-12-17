import { dtop } from "./dtop";
import { FOOTER } from "./footer";
import { VERIFIED } from "./recordings";
import { teachable, wordCount } from "./learn";
import { hideContacts } from "./privacy";
import { cap } from "./text";
import { json, type Env } from "./types";
import { istDay, wordOfDay } from "./wordofday";
import { publicRules } from "./laigelhdan";

const BASE = "https://paite.lamkalabs.com/daily";
const dayNo = (now: number) => Math.floor((now + 5.5 * 3600_000) / 86_400_000);

/** GET /api/daily: today's word, saying and sentence for the share cards. Public, same for everyone all IST day. */
export async function dailyApi(env: Env, now: number): Promise<Response> {
  const n = dayNo(now);
  const word = (await (await wordOfDay(env, now)).json()) as Record<string, unknown>;

  // Saying: a live proverb with both sides, as /proverbs shows it.
  const { results: ps } = await env.DB.prepare(
    "SELECT paite, english, explainer_en, entered_from FROM proverbs WHERE status = 'live' AND trim(COALESCE(paite, '')) <> '' AND trim(COALESCE(english, '')) <> '' ORDER BY id",
  ).all<{ paite: string; english: string; explainer_en: string | null; entered_from: string }>();
  const p = ps.length ? ps[n % ps.length] : null;
  const saying = p ? { paite: cap(p.paite), english: cap(p.entered_from === "en2pai" ? p.english : hideContacts(p.explainer_en ?? p.english)), href: `${BASE}#saying` } : null;

  // Sentence: a verified pair of 3-12 words, a line with an accepted recording first.
  const { results: vs } = await env.DB.prepare(
    `SELECT v.sentenceId AS id, v.paite, v.english,
       (SELECT max(x.id) FROM recordings x WHERE x.sentence_id = v.sentenceId AND x.status = 'accepted') AS audio
     FROM (${VERIFIED}) v WHERE trim(COALESCE(v.paite, '')) <> '' AND trim(COALESCE(v.english, '')) <> ''
     ORDER BY v.sentenceId, v.reviewId`,
  ).all<{ id: number; paite: string; english: string; audio: number | null }>();
  const seen = new Set<number>();
  const pool = vs.filter((s) => { const w = wordCount(s.paite); return w >= 3 && w <= 12 && teachable(s.paite) && !seen.has(s.id) && seen.add(s.id); });
  const heard = pool.filter((s) => s.audio);
  const pick = heard.length ? heard : pool;
  const s = pick.length ? pick[n % pick.length] : null;
  const sentence = s ? { id: s.id, paite: s.paite, english: s.english, audio: s.audio ? `/audio/${s.audio}` : null, href: `${BASE}#sentence` } : null;

  // Laigelhdan: the rule of the day, from the cached public list. Absent while there are no public rules with a wrong/right pair.
  const tips = (await publicRules(env, now)).filter((r) => r.examples.some((e) => e.wrong));
  const t = tips.length ? tips[n % tips.length] : null;
  const tip = t ? { title: t.title, title_en: t.title_en, slug: t.slug, examples: t.examples.filter((e) => e.wrong).slice(0, 2) } : null;

  return json({ date: istDay(now), word: { ...word, href: `${BASE}#word` }, saying, sentence, ...(tip ? { tip } : {}) }, 200, "public, max-age=300");
}

export function renderDaily(): string {
  const desc = "One Paite word, saying and sentence each day, ready to share as a picture.";
  const card = (id: string, label: string) => `<section class="dy" id="${id}" aria-labelledby="${id}-h" hidden>
<h2 id="${id}-h" class="dy-l">${label}</h2>
<p class="dy-p" lang="pck"></p><p class="dy-e"></p><p class="dy-x"></p>
<div class="dy-b"><button type="button" class="dy-play play" hidden></button><button type="button" class="dy-share">Share picture</button><button type="button" class="dy-copy">Copy link</button></div>
</section>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Today in Paite · Paite Daily</title>
<meta name="theme-color" content="#f5f1e8">
<meta name="description" content="${desc}">
<link rel="canonical" href="https://paite.lamkalabs.com/daily">
<meta property="og:site_name" content="Paite Daily">
<meta property="og:type" content="website">
<meta property="og:locale" content="en_IN">
<meta property="og:url" content="https://paite.lamkalabs.com/daily">
<meta property="og:title" content="Today in Paite · Paite Daily">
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
<link rel="stylesheet" href="/daily.css">
</head>
<body class="cp blue">
${dtop("")}
<header class="hero"><div class="hero-nav"><a class="back" href="/" data-back><span aria-hidden="true">&larr;</span> Back</a></div><h1>Today in Paite</h1><p>A word, a saying and a sentence, new every day. Share any of them as a picture.</p></header>
<main class="gl">
<div class="dy-wrap">
${card("word", "Word of the Day")}
${card("saying", "Pau Upa")}
${card("sentence", "Sentence of the Day")}
${card("tip", "Laigelhdan")}
<p class="empty" id="dy-empty" hidden>Today's cards could not load. Please try again.</p>
<p class="dy-st" id="dy-st" role="status" aria-live="polite"></p>
</div>
<noscript><p class="empty">The cards need JavaScript.</p></noscript>
${FOOTER}
</main>
<script src="/sharecard.js"></script>
<script src="/daily.js"></script>
<script src="/back.js"></script>
<script src="/pwa.js"></script>
<script src="/track.js"></script>
</body></html>`;
}
