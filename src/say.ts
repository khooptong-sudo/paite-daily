import { hashIp, mail } from "./apply";
import { key, matchChat, recordWant, tokens, verifiedPairs, type Pair } from "./chat";
import { dtop } from "./dtop";
import { fold, searchDictionary, searchSentences } from "./dictionary";
import { FOOTER } from "./footer";
import { finalPaite } from "./final";
import { accountSession } from "./login";
import { askByVoice, expireVoice } from "./sayvoice";
import { readSession } from "./session";
import { cleanText, normaliseEnglish } from "./text";
import { json, type Deps, type Env } from "./types";

const BASE = "https://paite.lamkalabs.com";
const DAY_MS = 86_400_000;
const PER_PHONE = 10, PER_IP = 30, ANSWER_BATCH = 50;

/** Starter packs: English only, written by us. The Paite shown beside each is looked up from verified pairs. */
export const PACKS: { id: string; title: string; phrases: string[] }[] = [
  { id: "birthday", title: "Birthday", phrases: ["Happy birthday.", "Happy birthday, grandma.", "Happy birthday, grandpa.", "May God bless you this year.", "I hope all your wishes come true.", "Thank you for coming to my party.", "Let us eat the cake."] },
  { id: "missing-home", title: "Missing home", phrases: ["I miss you.", "I miss home.", "I miss my mother's cooking.", "When are you coming home?", "I will come home soon.", "Is everyone well at home?", "Please call me tonight."] },
  { id: "grandparents", title: "Thanking grandparents", phrases: ["Thank you, grandma.", "Thank you, grandpa.", "Thank you for taking care of me.", "I am proud of you.", "I love you very much.", "Please tell me a story.", "You taught me so much."] },
  { id: "church", title: "Church", phrases: ["Let us pray.", "God is good.", "Praise the Lord.", "Thank you, Lord, for this day.", "The service starts at ten.", "Please sing with us.", "God bless you."] },
  { id: "christmas", title: "Christmas", phrases: ["Merry Christmas.", "Happy New Year.", "Christmas is coming.", "Let us sing Christmas carols.", "God bless your family this Christmas.", "Thank you for the gift.", "Come and eat with us."] },
  { id: "condolence", title: "Condolence", phrases: ["I am sorry for your loss.", "May he rest in peace.", "May she rest in peace.", "We are praying for your family.", "God will comfort you.", "I am here if you need me.", "He will always be in our hearts."] },
];

/** The latest accepted Paite of a sentence (alias `s`), or null. */
const paiteOf = (s: string) => `(SELECT ${finalPaite("a")} FROM answers a WHERE a.id = (SELECT r.accepted_answer_id FROM reviews r WHERE r.sentence_id = ${s}.id AND r.undone_at IS NULL AND r.accepted_answer_id IS NOT NULL ORDER BY r.id DESC LIMIT 1))`;
const audioOf = (s: string) => `(SELECT rc.id FROM recordings rc WHERE rc.sentence_id = ${s}.id AND rc.status = 'accepted' ORDER BY rc.id DESC LIMIT 1)`;

const body = async (req: Request): Promise<Record<string, unknown>> => { try { const b = await req.json(); return b && typeof b === "object" ? (b as Record<string, unknown>) : {}; } catch { return {}; } };

async function search(req: Request, env: Env, deps: Deps): Promise<Response> {
  const q = cleanText(new URL(req.url).searchParams.get("q"), 200);
  if (!q || q.length < 2) return json({ error: "bad_request" }, 400);
  const all = await verifiedPairs(env);
  const byE = new Map(all.map((p) => [key(p.english), p])), byP = new Map(all.map((p) => [key(p.paite), p]));
  const href = (english: string) => `/say?q=${encodeURIComponent(english)}`;
  const pairs: { id: number | null; paite: string; english: string; audio: string | null; href: string }[] = [];
  const seen = new Set<string>();
  const add = (x: { paite: string; english: string }, p: Pair | undefined, audio?: number | null) => {
    const k = key(x.english) + "|" + key(x.paite);
    if (seen.has(k) || pairs.length >= 6) return;
    seen.add(k);
    const a = p?.audio ?? audio ?? null;
    pairs.push({ id: p?.id ?? null, paite: x.paite, english: x.english, audio: a ? `/audio/${a}` : null, href: href(x.english) });
  };
  for (const x of await searchSentences(env, fold(q.slice(0, 80))).catch(() => [])) add(x, byE.get(key(x.english)) ?? byP.get(key(x.paite)));
  const m = await matchChat(env, q, deps.fetch ?? fetch, deps.now()).catch(() => null);
  if (m) add(m, byE.get(key(m.english)), m.audio);

  const words: { paite: string; english: string; href: string }[] = [];
  const wseen = new Set<string>();
  for (const term of [q.slice(0, 80), ...tokens(q).slice(0, 3)]) {
    if (words.length >= 4) break;
    for (const w of searchDictionary(term, term === q ? 4 : 2)) {
      if (words.length >= 4 || wseen.has(w.slug + w.lang)) continue;
      wseen.add(w.slug + w.lang);
      const t = w.senses[0]?.text ?? "";
      // A dictionary sense can run to several sentences with examples: show the start only (the entry has the rest).
      const brief = t.length > 80 ? t.slice(0, 80).replace(/[\s,;(]+\S*$/, "") + "…" : t;
      words.push({ paite: w.lang === "pck" ? w.head : brief, english: w.lang === "pck" ? brief : w.head, href: `/dictionary/${encodeURIComponent(w.slug)}` });
    }
  }
  const row = await env.DB.prepare("SELECT ask_count FROM chat_wants WHERE english_key = ?1").bind(normaliseEnglish(q)).first<{ ask_count: number }>();
  return json({ q, pairs, words, asked: row ? { count: row.ask_count } : null }, 200, "public, max-age=60");
}

async function ask(req: Request, env: Env, deps: Deps): Promise<Response> {
  const now = deps.now();
  const phone = await readSession(req.headers.get("X-Session"), now, env.SESSION_SECRET);
  if (!phone) return json({ error: "no_session" }, 401);
  const b = await body(req);
  const english = cleanText(b.english, 120);
  if (!english || english.length < 2 || !/\p{L}/u.test(english)) return json({ error: "bad_request" }, 400);
  const k = normaliseEnglish(english);
  const open = await env.DB.prepare("SELECT 1 AS x FROM say_requests WHERE phone_id = ?1 AND english_key = ?2 AND answered_at IS NULL").bind(phone, k).first();
  if (open) return json({ ok: true, already: true });
  const ip = await hashIp(req.headers.get("CF-Connecting-IP") ?? "unknown", env.SESSION_SECRET);
  const since = now - DAY_MS;
  const n = await env.DB.prepare("SELECT (SELECT count(*) FROM say_requests WHERE phone_id = ?1 AND created_at > ?3) AS p, (SELECT count(*) FROM say_requests WHERE ip_hash = ?2 AND created_at > ?3) AS i").bind(phone, ip, since).first<{ p: number; i: number }>();
  if ((n?.p ?? 0) >= PER_PHONE || (n?.i ?? 0) >= PER_IP) return json({ error: "slow_down" }, 429);
  const acct = await accountSession(req, env, now);
  const emailMe = b.email === true && !!acct?.email && acct.verified ? 1 : 0;
  return json({ ok: true, already: !(await insertRequest(env, english, phone, acct?.writerId ?? null, emailMe, ip, now)) });
}

/** Adds an open question (and counts the want). Returns the new row id, or null when the asker already has it open. */
export async function insertRequest(env: Env, english: string, phone: string, writerId: number | null, emailMe: number, ip: string | null, now: number): Promise<number | null> {
  await recordWant(env, english);
  const r = await env.DB.prepare("INSERT OR IGNORE INTO say_requests (english_key, english, phone_id, writer_id, email_me, ip_hash, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")
    .bind(normaliseEnglish(english), english, phone, writerId, emailMe, ip, now).run();
  return r.meta.changes ? r.meta.last_row_id : null;
}

export const VOICE_MINE = "SELECT id, status, created_at FROM say_voice WHERE (phone_id = ?1 OR writer_id = ?2) AND (status = 'pending' OR (status = 'declined' AND seen_at IS NULL)) ORDER BY id DESC LIMIT 20";

async function mine(req: Request, env: Env, deps: Deps): Promise<Response> {
  const now = deps.now();
  const phone = await readSession(req.headers.get("X-Session"), now, env.SESSION_SECRET);
  const acct = await accountSession(req, env, now);
  if (!phone && !acct) return json({ error: "no_session" }, 401);
  const who = [phone ?? "", acct?.writerId ?? -1] as const;
  const { results } = await env.DB.prepare(
    `SELECT q.id, q.english, q.created_at, q.answered_at, q.seen_at, ${paiteOf("s")} AS paite, ${audioOf("s")} AS audio, s.english AS s_english
       FROM say_requests q LEFT JOIN sentences s ON s.id = q.sentence_id
      WHERE q.phone_id = ?1 OR q.writer_id = ?2 ORDER BY q.id DESC LIMIT 100`,
  ).bind(...who).all<{ id: number; english: string; created_at: number; answered_at: number | null; seen_at: number | null; paite: string | null; audio: number | null; s_english: string | null }>();
  const items = (results ?? []).map((r) => {
    const answered = r.answered_at !== null && !!r.paite;
    return { english: r.english, asked_at: new Date(r.created_at).toISOString(), status: answered ? "answered" : "waiting",
      ...(answered ? { paite: r.paite, audio: r.audio ? `/audio/${r.audio}` : null, href: `/say?q=${encodeURIComponent(r.english)}`, new: r.seen_at === null } : {}) };
  });
  await env.DB.prepare("UPDATE say_requests SET seen_at = ?3 WHERE seen_at IS NULL AND answered_at IS NOT NULL AND (phone_id = ?1 OR writer_id = ?2)").bind(...who, now).run();
  const voice = ((await env.DB.prepare(VOICE_MINE).bind(...who).all<{ id: number; status: string; created_at: number }>()).results ?? []);
  const declined = voice.filter((v) => v.status === "declined");
  if (declined.length) await env.DB.prepare("UPDATE say_voice SET seen_at = ?3 WHERE status = 'declined' AND seen_at IS NULL AND (phone_id = ?1 OR writer_id = ?2)").bind(...who, now).run();
  return json({ requests: items, voice: voice.map((v) => ({ asked_at: new Date(v.created_at).toISOString(), status: v.status })) }, 200, "no-store");
}

async function wants(env: Env): Promise<Response> {
  const { results } = await env.DB.prepare(
    `SELECT w.english, w.ask_count, (SELECT ${paiteOf("s")} FROM sentences s WHERE s.english_key = w.english_key AND s.status = 'verified' ORDER BY s.id LIMIT 1) AS paite
       FROM chat_wants w WHERE w.vetted = 1 ORDER BY w.ask_count DESC, w.last_at DESC LIMIT 20`,
  ).all<{ english: string; ask_count: number; paite: string | null }>();
  const rows = results ?? [];
  return json({
    answered: rows.filter((r) => r.paite).map((r) => ({ english: r.english, paite: r.paite, count: r.ask_count })),
    waiting: rows.filter((r) => !r.paite).map((r) => ({ english: r.english, count: r.ask_count })),
  }, 200, "public, max-age=60");
}

async function packs(env: Env): Promise<Response> {
  const have = new Map((await verifiedPairs(env)).map((p) => [key(p.english), p]));
  return json({ packs: PACKS.map((p) => ({ id: p.id, title: p.title, phrases: p.phrases.map((english) => {
    const v = have.get(key(english));
    return { english, paite: v?.paite ?? null, audio: v?.audio ? `/audio/${v.audio}` : null };
  }) })) }, 200, "public, max-age=60");
}

export async function handleSay(req: Request, env: Env, deps: Deps): Promise<Response | null> {
  const { pathname } = new URL(req.url);
  if (pathname === "/api/say" && req.method === "GET") return search(req, env, deps);
  if (pathname === "/api/say/ask" && req.method === "POST") return ask(req, env, deps);
  if (pathname === "/api/say/voice" && req.method === "POST") return askByVoice(req, env, deps);
  if (pathname === "/api/say/mine" && req.method === "GET") return mine(req, env, deps);
  if (pathname === "/api/say/wants" && req.method === "GET") return wants(env);
  if (pathname === "/api/say/packs" && req.method === "GET") return packs(env);
  return null;
}

/** The pack phrases go into chat_wants once (ask_count 1), then through the usual AI vetting and review. Never duplicates. */
export async function seedPacks(env: Env): Promise<number> {
  const stmts = PACKS.flatMap((p) => p.phrases).map((e) => env.DB.prepare("INSERT OR IGNORE INTO chat_wants (english, english_key) VALUES (?1, ?2)").bind(e, normaliseEnglish(e)));
  const res = await env.DB.batch(stmts);
  return res.reduce((n, r) => n + (r.meta.changes ?? 0), 0);
}

/** Open requests whose phrase now has a verified pair: mark answered, and email once when the asker ticked the box. */
export async function answerSayRequests(env: Env, now: number, only?: number): Promise<{ answered: number; emailed: number }> {
  const { results } = await env.DB.prepare(
    `SELECT q.id, q.english, q.email_me, q.writer_id, s.id AS sid, ${paiteOf("s")} AS paite
       FROM say_requests q JOIN sentences s ON s.id = (SELECT s2.id FROM sentences s2 WHERE s2.english_key = q.english_key AND s2.status = 'verified' AND ${paiteOf("s2")} IS NOT NULL ORDER BY s2.id LIMIT 1)
      WHERE q.answered_at IS NULL AND q.id BETWEEN ?2 AND ?3 ORDER BY q.id LIMIT ?1`,
  ).bind(ANSWER_BATCH, only ?? 0, only ?? Number.MAX_SAFE_INTEGER).all<{ id: number; english: string; email_me: number; writer_id: number | null; sid: number; paite: string }>();
  let answered = 0, emailed = 0;
  for (const r of results ?? []) {
    const u = await env.DB.prepare("UPDATE say_requests SET answered_at = ?2, sentence_id = ?3 WHERE id = ?1 AND answered_at IS NULL").bind(r.id, now, r.sid).run();
    if (!u.meta.changes) continue;
    answered++;
    if (!r.email_me || !r.writer_id) continue;
    const w = await env.DB.prepare("SELECT email FROM writers WHERE id = ?1 AND email IS NOT NULL AND email_verified_at IS NOT NULL").bind(r.writer_id).first<{ email: string }>();
    if (w && (await mail(env, w.email, "Your Paite Daily question has an answer", `Your question on Paite Daily has an answer: ${r.english} \u2014 ${r.paite}\n${BASE}/say#mine\n`))) emailed++;
  }
  return { answered, emailed };
}

export async function runSay(env: Env, now: number) {
  await seedPacks(env);
  await expireVoice(env, now);
  return answerSayRequests(env, now);
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function renderSay(sitekey: string): string {
  const desc = "Type a line in English and see the Paite that people have checked. Not there yet? Ask the community.";
  return `<!doctype html>
<html lang="en" data-sitekey="${esc(sitekey)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>How do I say this? · Paite Daily</title>
<meta name="theme-color" content="#f5f1e8">
<meta name="description" content="${desc}">
<link rel="canonical" href="${BASE}/say">
<meta property="og:site_name" content="Paite Daily">
<meta property="og:type" content="website">
<meta property="og:locale" content="en_IN">
<meta property="og:url" content="${BASE}/say">
<meta property="og:title" content="How do I say this? · Paite Daily">
<meta property="og:description" content="${desc}">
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
<link rel="stylesheet" href="/daily.css">
<link rel="stylesheet" href="/say.css">
</head>
<body class="cp blue">
${dtop("say")}
<header class="hero"><div class="hero-nav"><a class="back" href="/" data-back><span aria-hidden="true">&larr;</span> Back</a></div><h1>How do I say this?</h1><p>Type it in English. You'll see Paite that people have checked.</p></header>
<main class="gl">
<div class="dy-wrap say">
<form id="say-form" class="say-form" role="search" autocomplete="off"><label class="say-l" for="say-q">In English</label><div class="say-row"><input id="say-q" name="q" type="search" minlength="2" maxlength="200" required placeholder="I miss you"><button type="submit" class="say-go">Search</button></div></form>
<div class="say-voice" id="say-voice" hidden><button type="button" class="say-mic" id="sv-rec"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 14a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v5a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.9V21h2v-3.1A7 7 0 0 0 19 11z"/></svg> Ask by voice</button>
<div id="sv-box" hidden><p class="say-e" id="sv-line" aria-live="polite"></p><div class="say-btns"><button type="button" id="sv-stop" hidden>Stop</button><button type="button" id="sv-play" hidden>Play</button><button type="button" id="sv-again" hidden>Record again</button><button type="button" id="sv-send" hidden>Send</button></div><audio id="sv-audio" hidden></audio><p class="dy-x">A Paite Daily reviewer listens and writes your question down. The recording is then deleted.</p></div></div>
<p class="dy-st" id="say-st" role="status" aria-live="polite"></p>
<p class="dy-x"><a href="/try">Want to try writing it yourself? Mistakes welcome</a></p>
<section id="say-res" hidden aria-label="Results"><div id="say-pairs"></div><h2 class="dy-l" id="say-wh" hidden>Words</h2><ul class="say-words" id="say-words"></ul>
<div class="dy say-ask" id="say-ask"><h2 class="dy-l">None of these?</h2><form id="say-askform"><p class="say-q" id="say-askq"></p><label class="say-mail" id="say-mail" hidden><input type="checkbox" id="say-email" checked> Email me when it's answered</label><button type="submit" class="say-btn">Ask the community</button></form><p class="dy-x" id="say-asked"></p><p class="dy-x"><a href="/elder">Questions about customs or meaning? Ask an Elder</a></p></div></section>
<section class="dy" id="mine" hidden aria-labelledby="mine-h"><h2 class="dy-l" id="mine-h">Your questions</h2><ul class="say-list" id="say-mine"></ul></section>
<section class="dy" id="wants" aria-labelledby="wants-h" hidden><h2 class="dy-l" id="wants-h">Things people want to say</h2><h3 class="say-h" id="wants-ah" hidden>Answered</h3><ul class="say-list" id="wants-a"></ul><h3 class="say-h" id="wants-wh" hidden>Waiting</h3><ul class="say-list" id="wants-w"></ul></section>
<section class="dy" id="packs" aria-labelledby="packs-h"><h2 class="dy-l" id="packs-h">Starter packs</h2><div class="say-tabs" id="say-tabs" role="group" aria-label="Packs"></div><ul class="say-list" id="say-pack"></ul></section>
<noscript><p class="empty">This page needs JavaScript.</p></noscript>
</div>
${FOOTER}
</main>
<script src="/sharecard.js"></script>
<script src="/say.js"></script>
<script src="/back.js"></script>
<script src="/pwa.js"></script>
<script src="/track.js"></script>
</body></html>`;
}
