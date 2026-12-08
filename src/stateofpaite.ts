import { activeReviewers } from "./access";
import { dateLine } from "./certificates";
import { esc } from "./contributors";
import { dtop } from "./dtop";
import { binds } from "./events";
import { FOOTER } from "./footer";
import { hideContacts } from "./privacy";
import { cleanPlace } from "./places";
import { json, type Env } from "./types";
import dict from "./dictionary.json";

// State of Paite (plans/056-state-of-paite.md): a yearly report of numbers and English only. The AI writes nothing here.
// The counts run at most once a day (the nightly job, or the owner's "Rebuild now") and are stored in state_reports as one
// JSON row; a page view reads only that row. Rows read by a build: whole-table aggregate scans of reviews, answers, glossary,
// recordings, word_recordings, word_submissions, word_links and oral_recordings (no index on their date columns), plus
// writings, books, songs and proverbs; joins use reviews_by_accepted_answer, and no count is a correlated subquery
// (test/stateofpaite.test.ts runs EXPLAIN QUERY PLAN on every statement).

const SITE = "https://paite.lamkalabs.com";
export const MIN_PLACE = 3, TOP = 20;
const DICT_ENTRIES = (dict as { entries: unknown[] }).entries.length;
const CONCEPT_DOI = "10.5281/zenodo.23349155";

export type Pair = { y: number; a: number };
export type Item = { name: string; n: number };
export type Report = {
  year: number; sentences: Pair; dict: number; glossary: Pair; wordSubs: Pair; wordLinks: Pair; words: Pair;
  recordings: Pair; wordRecordings: Pair; oral: Pair; voices: Pair; hours: Pair; speakers: Pair;
  villages: Pair; villageList: Item[]; villageMore: number; clans: Pair; clanList: Item[]; clanMore: number;
  writings: Pair; books: Pair; songs: Pair; proverbs: Pair; wiki: Pair; contributors: Pair; reviewers: Pair;
};

// ---------------------------------------------------------------------------------------------------- counts

type Cond = { T: (c: string) => string; M: (c: string) => string };
/** ?1..?2 are the year's bounds as TEXT dates, ?3..?4 as milliseconds. All-time conditions bind nothing. */
export const YEAR: Cond = { T: (c) => `${c} >= ?1 AND ${c} < ?2`, M: (c) => `${c} >= ?3 AND ${c} < ?4` };
export const ALL: Cond = { T: () => "1 = 1", M: () => "1 = 1" };
const WHO = (w: string, p: string) => `CASE WHEN ${w} IS NOT NULL THEN 'w' || ${w} ELSE 'p' || ${p} END`;

/** Every count query, by name. Scalars return n (and ms); the three place queries return name, n rows. */
export const SQL = (c: Cond): Record<string, string> => ({
  sentences: `SELECT count(*) AS n FROM reviews WHERE decision = 'accept' AND undone_at IS NULL AND ${c.T("created_at")}`,
  glossary: `SELECT count(*) AS n FROM glossary WHERE hidden = 0 AND ${c.T("created_at")}`,
  wordSubs: `SELECT count(*) AS n FROM word_submissions WHERE status = 'approved' AND ${c.T("decided_at")}`,
  wordLinks: `SELECT count(*) AS n FROM word_links WHERE status = 'approved' AND ${c.T("decided_at")}`,
  recordings: `SELECT count(*) AS n, coalesce(sum(duration_ms), 0) AS ms FROM recordings WHERE status = 'accepted' AND ${c.T("reviewed_at")}`,
  wordRecordings: `SELECT count(*) AS n, coalesce(sum(duration_ms), 0) AS ms FROM word_recordings WHERE status = 'accepted' AND ${c.T("reviewed_at")}`,
  oral: `SELECT count(*) AS n, coalesce(sum(duration_ms), 0) AS ms FROM oral_recordings WHERE status = 'accepted' AND ${c.M("reviewed_at")}`,
  speakers: `SELECT count(*) AS n FROM (
    SELECT ${WHO("writer_id", "phone_id")} AS k FROM recordings WHERE status = 'accepted' AND ${c.T("reviewed_at")}
    UNION SELECT ${WHO("writer_id", "phone_id")} FROM word_recordings WHERE status = 'accepted' AND ${c.T("reviewed_at")}
    UNION SELECT 'w' || writer_id FROM oral_recordings WHERE status = 'accepted' AND ${c.M("reviewed_at")})`,
  // D1 allows at most 5 terms in one compound SELECT, so the 7 sources are two nested groups.
  contributors: `SELECT count(*) AS n FROM (SELECT k FROM (
    SELECT ${WHO("x.writer_id", "x.phone_id")} AS k FROM answers x JOIN reviews r ON r.accepted_answer_id = x.id AND r.decision = 'accept' AND r.undone_at IS NULL WHERE ${c.T("r.created_at")}
    UNION SELECT ${WHO("writer_id", "phone_id")} FROM word_submissions WHERE status = 'approved' AND ${c.T("decided_at")}
    UNION SELECT ${WHO("writer_id", "phone_id")} FROM word_links WHERE status = 'approved' AND ${c.T("decided_at")}
    UNION SELECT ${WHO("writer_id", "phone_id")} FROM recordings WHERE status = 'accepted' AND ${c.T("reviewed_at")})
    UNION SELECT k FROM (
    SELECT ${WHO("writer_id", "phone_id")} AS k FROM word_recordings WHERE status = 'accepted' AND ${c.T("reviewed_at")}
    UNION SELECT 'w' || writer_id FROM oral_recordings WHERE status = 'accepted' AND ${c.M("reviewed_at")}
    UNION SELECT 'w' || writer_id FROM writings WHERE status = 'published' AND ${c.M("published_at")}))`,
  reviewers: `SELECT count(DISTINCT lower(reviewer_email)) AS n FROM reviews WHERE ${c.T("created_at")}`,
  writings: `SELECT count(*) AS n FROM writings WHERE status = 'published' AND ${c.M("published_at")}`,
  books: `SELECT count(*) AS n FROM books WHERE status = 'ready' AND ${c.M("created_at")}`,
  songs: `SELECT count(*) AS n FROM songs WHERE status = 'published' AND ${c.M("published_at")}`,
  proverbs: `SELECT count(*) AS n FROM proverbs WHERE status = 'live' AND ${c.T("coalesce(reviewed_at, created_at)")}`,
  placesAnswers: `SELECT place AS name, count(*) AS n FROM answers WHERE place IS NOT NULL AND status IN ('accepted', 'also_correct') AND ${c.T("created_at")} GROUP BY place`,
  placesOral: `SELECT coalesce(nullif(trim(village), ''), nullif(trim(place), '')) AS name, count(*) AS n FROM oral_recordings WHERE status = 'accepted' AND ${c.M("reviewed_at")} GROUP BY 1`,
  clans: `SELECT nullif(trim(clan), '') AS name, count(*) AS n FROM oral_recordings WHERE status = 'accepted' AND ${c.M("reviewed_at")} GROUP BY 1`,
});
/** The wiki's published articles and entities: ?1..?2 the year's bounds in milliseconds. */
export const WIKI_SQL = `SELECT
  (SELECT count(*) FROM kb_articles WHERE status = 'published' AND published_at >= ?1 AND published_at < ?2) + (SELECT count(*) FROM kb_entities WHERE status = 'published' AND published_at >= ?1 AND published_at < ?2) AS y,
  (SELECT count(*) FROM kb_articles WHERE status = 'published') + (SELECT count(*) FROM kb_entities WHERE status = 'published') AS a`;

type Rows = { name: string | null; n: number; ms?: number }[];
/** Names tidied like the places page, merged, ranked; only names with at least MIN_PLACE items are listed. */
function ranked(...sets: Rows[]): { distinct: number; list: Item[]; more: number } {
  const m = new Map<string, number>();
  for (const r of sets.flat()) {
    const name = r.name ? cleanPlace(hideContacts(r.name)) : null;
    if (name) m.set(name, (m.get(name) ?? 0) + r.n);
  }
  const all = [...m].filter(([, n]) => n >= MIN_PLACE).map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
  return { distinct: m.size, list: all.slice(0, TOP), more: Math.max(0, all.length - TOP) };
}

/** Counts a year, all in one D1 batch (year and all-time versions of every query) and one WIKI query. */
export async function buildReport(env: Env, year: number, now: number): Promise<boolean> {
  const cur = await env.DB.prepare("SELECT status FROM state_reports WHERE year = ?1").bind(year).first<{ status: string }>();
  if (cur?.status === "published") return false;
  const v = [`${year}-01-01 00:00:00`, `${year + 1}-01-01 00:00:00`, Date.UTC(year, 0, 1), Date.UTC(year + 1, 0, 1)];
  const [yq, aq] = [Object.entries(SQL(YEAR)), Object.entries(SQL(ALL))];
  const rs = await env.DB.batch<{ name: string | null; n: number; ms?: number }>([...yq, ...aq].map(([, q]) => env.DB.prepare(q).bind(...binds(q, v as unknown as number[]))));
  const by = (half: number) => Object.fromEntries(yq.map(([k], i) => [k, rs[half * yq.length + i]!.results]));
  const Y = by(0), A = by(1);
  const wiki = (await env.WIKI.prepare(WIKI_SQL).bind(v[2], v[3]).first<Pair>()) ?? { y: 0, a: 0 };
  const n = (r: Record<string, Rows>, k: string) => r[k]![0]?.n ?? 0;
  const ms = (r: Record<string, Rows>, k: string) => r[k]![0]?.ms ?? 0;
  const pair = (k: string): Pair => ({ y: n(Y, k), a: n(A, k) });
  const sum = (...ps: Pair[]): Pair => ({ y: ps.reduce((s, p) => s + p.y, 0), a: ps.reduce((s, p) => s + p.a, 0) });
  const [glossary, wordSubs, wordLinks, recordings, wordRecordings, oral] = ["glossary", "wordSubs", "wordLinks", "recordings", "wordRecordings", "oral"].map(pair) as [Pair, Pair, Pair, Pair, Pair, Pair];
  const vy = ranked(Y.placesAnswers!, Y.placesOral!), va = ranked(A.placesAnswers!, A.placesOral!), cy = ranked(Y.clans!), ca = ranked(A.clans!);
  const report: Report = {
    year, sentences: pair("sentences"), dict: DICT_ENTRIES, glossary, wordSubs, wordLinks,
    words: { y: glossary.y + wordSubs.y + wordLinks.y, a: DICT_ENTRIES + glossary.a + wordSubs.a + wordLinks.a },
    recordings, wordRecordings, oral, voices: sum(recordings, wordRecordings, oral),
    hours: { y: ms(Y, "recordings") + ms(Y, "wordRecordings") + ms(Y, "oral"), a: ms(A, "recordings") + ms(A, "wordRecordings") + ms(A, "oral") },
    speakers: pair("speakers"),
    villages: { y: vy.distinct, a: va.distinct }, villageList: va.list, villageMore: va.more,
    clans: { y: cy.distinct, a: ca.distinct }, clanList: ca.list, clanMore: ca.more,
    writings: pair("writings"), books: pair("books"), songs: pair("songs"), proverbs: pair("proverbs"), wiki,
    contributors: pair("contributors"), reviewers: { y: n(Y, "reviewers"), a: (await activeReviewers(env)).length },
  };
  const r = await env.DB.prepare(`INSERT INTO state_reports (year, data, status, built_at) VALUES (?1, ?2, 'draft', ?3)
    ON CONFLICT (year) DO UPDATE SET data = excluded.data, built_at = excluded.built_at WHERE state_reports.status = 'draft'`).bind(year, JSON.stringify(report), now).run();
  return r.meta.changes > 0;
}

async function publish(env: Env, year: number, now: number): Promise<boolean> {
  return (await env.DB.prepare("UPDATE state_reports SET status = 'published', published_at = ?2 WHERE year = ?1 AND status = 'draft'").bind(year, now).run()).meta.changes > 0;
}

/** The nightly job: rebuild this year's draft; on 1 January (UTC) build last year one last time and publish it. */
export async function runStateReport(env: Env, now: number): Promise<{ draft: number | null; published: number | null }> {
  const d = new Date(now), year = d.getUTCFullYear();
  let published: number | null = null;
  if (d.getUTCMonth() === 0 && d.getUTCDate() === 1) {
    await buildReport(env, year - 1, now);
    if (await publish(env, year - 1, now)) published = year - 1;
  }
  return { draft: (await buildReport(env, year, now)) ? year : null, published };
}

export async function latestPublishedYear(env: Env): Promise<number | null> {
  return (await env.DB.prepare("SELECT year FROM state_reports WHERE status = 'published' ORDER BY year DESC LIMIT 1").first<{ year: number }>())?.year ?? null;
}
export async function publishedYears(env: Env): Promise<number[]> {
  return (await env.DB.prepare("SELECT year FROM state_reports WHERE status = 'published' ORDER BY year").all<{ year: number }>()).results.map((r) => r.year);
}

// ---------------------------------------------------------------------------------------------------- admin (owner only)

export async function handleStateAdmin(pathname: string, method: string, b: Record<string, unknown>, env: Env, owner: boolean, now: number): Promise<Response | null> {
  if (!pathname.startsWith("/admin/api/state-of-paite")) return null;
  if (!owner) return json({ error: "owner_only" }, 403);
  if (pathname === "/admin/api/state-of-paite" && method === "GET") {
    const { results } = await env.DB.prepare("SELECT year, status, built_at, published_at FROM state_reports ORDER BY year DESC LIMIT 20").all();
    return json({ reports: results, current: new Date(now).getUTCFullYear() });
  }
  const m = /^\/admin\/api\/state-of-paite\/(rebuild|publish|unpublish)$/.exec(pathname);
  if (!m || method !== "POST") return json({ error: "not_found" }, 404);
  const year = b.year;
  if (typeof year !== "number" || !Number.isInteger(year) || year < 2020 || year > new Date(now).getUTCFullYear()) return json({ error: "bad_request" }, 400);
  if (m[1] === "rebuild") return (await buildReport(env, year, now)) ? json({ ok: true }) : json({ error: "published", message: "Unpublish the year before rebuilding it." }, 409);
  if (m[1] === "publish") {
    if (await publish(env, year, now)) return json({ ok: true });
    return json({ error: "not_a_draft" }, 409);
  }
  const r = await env.DB.prepare("UPDATE state_reports SET status = 'draft', published_at = NULL WHERE year = ?1 AND status = 'published'").bind(year).run();
  return r.meta.changes ? json({ ok: true }) : json({ error: "not_published" }, 409);
}

// ---------------------------------------------------------------------------------------------------- pages

const num = (n: number) => Math.round(n).toLocaleString("en-US");
/** Milliseconds as hours: one decimal under 10 hours, whole hours above. */
export const hours = (ms: number) => { const h = ms / 3_600_000; return h < 10 ? (Math.round(h * 10) / 10).toLocaleString("en-US", { minimumFractionDigits: 1 }) : num(h); };
const pl = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;

const foot = (year: number) => `<footer class="tp-foot"><span>State of Paite ${year}</span><span>paite.lamkalabs.com/state-of-paite</span></footer>`;
const head = (year: number, title: string, inst = "") => `<header class="tp-head"><p class="tp-mark">PAITE DAILY · STATE OF PAITE ${year}</p><h2 class="tp-title">${esc(title)}</h2><hr class="tp-rule">${inst ? `<p class="tp-inst">${esc(inst)}</p>` : ""}</header>`;
const sheet = (year: number, title: string, inner: string, cls = "") => `<div class="tp-wrap"><section class="tp-sheet sp-sheet${cls ? ` ${cls}` : ""}" aria-label="${esc(title)}"><div class="tp-body">${inner}</div>${foot(year)}</section></div>`;
const table = (rows: [string, string, string][], year: number) => `<table class="tp-t sp-t"><thead><tr><th scope="col"></th><th scope="col">${year}</th><th scope="col">All time</th></tr></thead><tbody>${rows.map(([l, y, a]) => `<tr><td>${esc(l)}</td><td>${y}</td><td>${a}</td></tr>`).join("")}</tbody></table>`;
const row = (label: string, p: Pair): [string, string, string] => [label, num(p.y), num(p.a)];
const line = (s: string) => `<p class="sp-line">${esc(s)}</p>`;
const bars = (items: Item[], more: number, empty: string) => items.length
  ? `<ol class="sp-bars">${items.map((i) => `<li><span class="sp-name">${esc(i.name)}</span><span class="sp-bar"><i style="width:${Math.max(2, Math.round((i.n / items[0]!.n) * 100))}%"></i></span><span class="sp-n">${num(i.n)}</span></li>`).join("")}</ol>${more ? `<p class="sp-more">and ${num(more)} more</p>` : ""}`
  : `<p class="sp-more">${esc(empty)}</p>`;
const fig = (n: string, label: string, all: string) => `<div class="sp-fig"><b>${n}</b><span>${esc(label)}</span><small>${all} all time</small></div>`;

/** The report: 8 A4 portrait sheets (teach.css sheet styles, stateofpaite.css for the rest). */
export function reportSheets(r: Report, issued: string): string {
  const Y = r.year;
  const cover = sheet(Y, `State of Paite ${Y}`, `<header class="tp-head sp-cover-head"><p class="tp-mark">PAITE DAILY</p><h2 class="sp-cover-title">State of Paite ${Y}</h2><hr class="tp-rule"><p class="sp-cover-line">What the Paite community gave to its language in ${Y}, checked by Paite speakers.</p><p class="sp-cover-date">${esc(issued)}</p></header>`, "sp-cover");
  const glance = sheet(Y, "At a glance", head(Y, "At a glance", `The numbers for ${Y}, with the total since the site began.`) + `<div class="sp-grid">${[
    fig(num(r.sentences.y), "Verified sentences", num(r.sentences.a)),
    fig(num(r.words.y), "Words added", num(r.words.a)),
    fig(num(r.voices.y), "Recordings", num(r.voices.a)),
    fig(hours(r.hours.y), "Hours of Paite voices", hours(r.hours.a)),
    fig(num(r.villages.y), "Villages heard", num(r.villages.a)),
    fig(num(r.contributors.y), "Contributors", num(r.contributors.a)),
  ].join("")}</div>`);
  const words = sheet(Y, "Words and sentences", head(Y, "Words and sentences") + `<h3 class="tp-h4">Sentences</h3>${table([row("Sentences checked by Paite speakers", r.sentences)], Y)}${line(`Paite speakers checked ${pl(r.sentences.y, "sentence")} this year.`)}`
    + `<h3 class="tp-h4 sp-gap">Words</h3>${table([["Dictionary entries", "–", num(r.dict)], row("Glossary words", r.glossary), row("Words approved from contributors", r.wordSubs), row("Word links approved", r.wordLinks), row("Words added", r.words)], Y)}${line(`${pl(r.words.y, "word")} ${r.words.y === 1 ? "was" : "were"} added this year.`)}`);
  const voices = sheet(Y, "Voices", head(Y, "Voices") + table([row("Sentence recordings", r.recordings), row("Word recordings", r.wordRecordings), row("Oral recordings", r.oral), row("All recordings", r.voices), ["Hours of Paite voices", hours(r.hours.y), hours(r.hours.a)], row("Speakers", r.speakers)], Y) + line(`${pl(r.voices.y, "recording")} of spoken Paite ${r.voices.y === 1 ? "was" : "were"} accepted this year.`));
  const places = sheet(Y, "Villages and clans", head(Y, "Villages and clans", `Places and clans with at least ${MIN_PLACE} items. All time.`) + `<h3 class="tp-h4">Villages</h3>${bars(r.villageList, r.villageMore, "Not enough items by place yet.")}<h3 class="tp-h4 sp-gap">Clans</h3>${bars(r.clanList, r.clanMore, "Not enough items by clan yet.")}`);
  const writing = sheet(Y, "Writing", head(Y, "Writing") + table([row("Writings published", r.writings), row("Books ready to read", r.books), row("Songs published", r.songs), row("Proverbs live", r.proverbs), row("Paite Wiki entries", r.wiki)], Y) + line(`${pl(r.writings.y, "writing")} ${r.writings.y === 1 ? "was" : "were"} published this year.`));
  const people = sheet(Y, "People", head(Y, "People") + table([row("Contributors", r.contributors), row("Reviewers", r.reviewers)], Y)
    + `<p class="sp-line">Thank you to everyone who took part. The people behind this work are listed on the <a href="/contributors">contributors page</a>.</p>`
    + `<h3 class="tp-h4 sp-gap">How to cite</h3><p class="sp-line">Paite Daily, State of Paite ${Y}, paite.lamkalabs.com/state-of-paite/${Y}. The open dataset behind it: doi.org/${CONCEPT_DOI}, which always points to the newest release.</p>`);
  const back = sheet(Y, "How these numbers are counted", head(Y, "How these numbers are counted") + `<ol class="sp-notes">${[
    "A sentence counts when a Paite speaker accepted it and the acceptance was not undone. Its year is the year it was accepted.",
    "Words are the dictionary entries, the glossary, and the words and word links a reviewer approved.",
    "Recordings count once a reviewer accepted them. Hours add up the length of the recordings that have one.",
    "A village or clan is listed only with at least 3 items, so no single person can be picked out by place.",
    `Contributors are the different accounts or devices with at least one checked item in ${Y}. The numbers are counted once a day.`,
  ].map((s) => `<li>${esc(s)}</li>`).join("")}</ol><p class="sp-site">paite.lamkalabs.com</p>`);
  return [cover, glance, words, voices, places, writing, people, back].join("");
}

function shell(title: string, desc: string, path: string, h1: string, lead: string, main: string, noindex = false): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)} · Paite Daily</title>
<meta name="theme-color" content="#f5f1e8">
${noindex ? '<meta name="robots" content="noindex">\n' : ""}<meta name="description" content="${esc(desc)}">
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
<link rel="stylesheet" href="/stateofpaite.css">
</head>
<body class="cp blue">
${dtop("")}
<header class="hero"><div class="hero-nav"><a class="back" href="/learn"><span aria-hidden="true">&larr;</span> Learn</a></div><h1>${esc(h1)}</h1><p>${esc(lead)}</p></header>
<main class="gl">
<div class="ln">${main}</div>
${FOOTER}
</main>
<script src="/stateofpaite.js"></script>
<script src="/pwa.js"></script>
<script src="/track.js"></script>
</body></html>`;
}

const html = (s: string, status = 200, cache = "public, max-age=3600") => new Response(s, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": cache } });
const notFound = () => html(shell("Report not found", "This report is not available.", "/state-of-paite", "State of Paite", "This report is not available.", '<p class="ln-read"><a href="/state-of-paite">State of Paite</a></p>', true), 404, "no-store");

/** GET /state-of-paite and /state-of-paite/<year>. isOwner is asked only for a draft or the "comes out" page. Null when not ours. */
export async function handleState(req: Request, env: Env, now: number, isOwner: (req: Request) => Promise<boolean>): Promise<Response | null> {
  const { pathname } = new URL(req.url);
  if (req.method !== "GET") return null;
  if (pathname === "/state-of-paite" || pathname === "/state-of-paite/") {
    const y = await latestPublishedYear(env);
    if (y) return new Response(null, { status: 302, headers: { location: `/state-of-paite/${y}`, "cache-control": "public, max-age=300" } });
    let draft = "";
    if (await isOwner(req)) {
      const d = await env.DB.prepare("SELECT year FROM state_reports WHERE status = 'draft' ORDER BY year DESC LIMIT 1").first<{ year: number }>();
      if (d) draft = `<p class="ln-read"><a href="/state-of-paite/${d.year}">See the ${d.year} draft</a></p>`;
    }
    return html(shell("State of Paite", "A yearly report on the Paite language, as the community gave it to this site.", "/state-of-paite", "State of Paite", "A yearly report on the Paite language.", `<p>The first State of Paite report comes out on 1 January 2027.</p>${draft}`), 200, draft ? "no-store" : "public, max-age=300");
  }
  const m = /^\/state-of-paite\/(\d{4})$/.exec(pathname);
  if (!m) return notFound();
  const row = await env.DB.prepare("SELECT data, status, built_at, published_at FROM state_reports WHERE year = ?1").bind(Number(m[1])).first<{ data: string; status: string; built_at: number; published_at: number | null }>();
  if (!row) return notFound();
  const draft = row.status !== "published";
  if (draft && !(await isOwner(req))) return notFound();
  const r = JSON.parse(row.data) as Report, path = `/state-of-paite/${r.year}`;
  const issued = draft ? `Draft: ${r.year} so far. Updated ${dateLine(row.built_at)}` : `Issued ${dateLine(row.published_at ?? row.built_at)}`;
  const bar = `<div class="tp-bar">${draft ? '<p class="sp-draft">Draft. Only you can see this page.</p>' : ""}<button type="button" class="ln-b ln-go" id="sp-print">Print or save as PDF</button><button type="button" class="ln-b" id="sp-copy" data-url="${SITE}${path}">Copy link</button><span class="dy-st" id="sp-st" role="status" aria-live="polite"></span></div>`;
  return html(shell(`State of Paite ${r.year}`, `What the Paite community gave to its language in ${r.year}, checked by Paite speakers.`, path, `State of Paite ${r.year}`, "Print it on A4, or save it as a PDF.", bar + reportSheets(r, issued), draft), 200, draft ? "private, no-store" : "public, max-age=3600");
}
