import { activeReviewers } from "./access";
import { esc } from "./contributors";
import { dtop } from "./dtop";
import { FOOTER } from "./footer";
import { accountSession } from "./login";
import { hideContacts } from "./privacy";
import { json, type Env } from "./types";

// Certificates (plans/054-certificates.md). English only; the AI writes no Paite. Earned by milestones of work a
// Paite speaker has checked. Numbers and the name are frozen when issued, so /verify reads one row by its code.
// Counts run only for the signed-in person, at most once a minute per account and kind (kept in this isolate),
// and again once when they issue. Every count is an index range read (answers_by_writer_time, reviews_by_accepted_answer,
// recordings_by_writer, word_recordings_by_writer, word_submissions_by_writer, reviews_by_reviewer).

const SITE = "https://paite.lamkalabs.com";
const IST = 330 * 60_000, CACHE_MS = 60_000;

export type Kind = "contributor" | "voice" | "reviewer";
export const KINDS: Kind[] = ["contributor", "voice", "reviewer"];
export const MILESTONES: Record<Kind, number[]> = { contributor: [10, 50, 100, 500, 1000], voice: [10, 50, 100, 500, 1000], reviewer: [100, 500, 1000, 5000] };
const TITLE: Record<Kind, string> = { contributor: "Certificate of Contribution", voice: "Certificate of Voice", reviewer: "Certificate of Review Service" };
const LABEL: Record<Kind, string> = { contributor: "Sentences and words", voice: "Recordings", reviewer: "Reviewing" };
export const reason = (k: Kind, n: number) => k === "contributor" ? `for ${n} Paite sentences and words, each checked by a Paite speaker`
  : k === "voice" ? `for ${n} recordings of spoken Paite, each checked by a Paite speaker` : `for checking ${n} Paite contributions as a reviewer`;

/** The count queries per kind; ?1 is the writer id (reviewer: the reviewer's email). */
export const COUNT_SQL: Record<Kind, string[]> = {
  contributor: [
    "SELECT count(*) AS n FROM answers x JOIN reviews r ON r.accepted_answer_id = x.id AND r.decision = 'accept' AND r.undone_at IS NULL WHERE x.writer_id = ?1",
    "SELECT count(*) AS n FROM word_submissions WHERE writer_id = ?1 AND status = 'approved'",
  ],
  voice: [
    "SELECT count(*) AS n FROM recordings WHERE writer_id = ?1 AND status = 'accepted'",
    "SELECT count(*) AS n FROM word_recordings WHERE writer_id = ?1 AND status = 'accepted'",
  ],
  reviewer: ["SELECT count(*) AS n FROM reviews WHERE reviewer_email = ?1 COLLATE NOCASE AND undone_at IS NULL"],
};
/** The milestones a count has reached, and the next one (null when all are reached). */
export const reached = (k: Kind, n: number) => MILESTONES[k].filter((m) => n >= m);
export const nextMilestone = (k: Kind, n: number) => MILESTONES[k].find((m) => n < m) ?? null;

const cache = new Map<string, { at: number; n: number }>();
export const clearCountCache = () => cache.clear();

/** Is this person an active reviewer (a confirmed email that is a reviewer's)? Returns the email, or null. */
async function reviewerEmail(env: Env, writerId: number): Promise<string | null> {
  const w = await env.DB.prepare("SELECT email FROM writers WHERE id = ?1 AND email_verified_at IS NOT NULL").bind(writerId).first<{ email: string | null }>();
  const e = w?.email?.toLowerCase();
  return e && (await activeReviewers(env)).some((r) => r.email === e) ? e : null;
}

/** Counts for the given kinds in one batch. fresh skips the one-minute cache. */
export async function countFor(env: Env, writerId: number, kinds: Kind[], now: number, fresh = false): Promise<Partial<Record<Kind, number>>> {
  const out: Partial<Record<Kind, number>> = {};
  const need: Kind[] = [];
  for (const k of kinds) {
    const c = cache.get(`${writerId}:${k}`);
    if (!fresh && c && now - c.at < CACHE_MS) out[k] = c.n; else need.push(k);
  }
  const email = need.includes("reviewer") ? await reviewerEmail(env, writerId) : null;
  const todo = need.filter((k) => k !== "reviewer" || email);
  if (todo.length) {
    const qs = todo.flatMap((k) => COUNT_SQL[k].map((q) => env.DB.prepare(q).bind(k === "reviewer" ? email : writerId)));
    const rs = await env.DB.batch<{ n: number }>(qs);
    let i = 0;
    for (const k of todo) { out[k] = COUNT_SQL[k].reduce((s) => s + (rs[i++]!.results[0]?.n ?? 0), 0); cache.set(`${writerId}:${k}`, { at: now, n: out[k]! }); }
  }
  for (const k of need) out[k] ??= 0;
  return out;
}

// ---------------------------------------------------------------------------------------------------- codes

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 letters and digits: no 0, O, 1, I
export function newCode(): string {
  return [...crypto.getRandomValues(new Uint8Array(10))].map((b) => ALPHABET[b & 31]).join("");
}
export const showCode = (c: string) => `${c.slice(0, 5)}-${c.slice(5)}`;
/** "abcde-fghjk" or "ABCDEFGHJK" -> "ABCDEFGHJK"; null when it cannot be a code. */
export function parseCode(s: string): string | null {
  try { s = decodeURIComponent(s); } catch { return null; }
  const c = s.replace(/[\s-]/g, "").toUpperCase();
  return c.length === 10 && [...c].every((ch) => ALPHABET.includes(ch)) ? c : null;
}

// ---------------------------------------------------------------------------------------------------- issue

type Cert = { id: number; code: string; writer_id: number; kind: Kind; milestone: number; count: number; name: string; issued_at: number; revoked_at: number | null };
const CERT_COLS = "id, code, writer_id, kind, milestone, count, name, issued_at, revoked_at";

export async function issue(env: Env, writerId: number, kind: Kind, milestone: number, now: number): Promise<{ cert: Cert } | { error: "not_earned" | "not_a_reviewer" | "not_found" }> {
  const have = () => env.DB.prepare(`SELECT ${CERT_COLS} FROM certificates WHERE writer_id = ?1 AND kind = ?2 AND milestone = ?3`).bind(writerId, kind, milestone).first<Cert>();
  const old = await have();
  if (old) return { cert: old };
  if (kind === "reviewer" && !(await reviewerEmail(env, writerId))) return { error: "not_a_reviewer" };
  const n = (await countFor(env, writerId, [kind], now, true))[kind] ?? 0;
  if (n < milestone) return { error: "not_earned" };
  const w = await env.DB.prepare("SELECT name, honorific FROM writers WHERE id = ?1").bind(writerId).first<{ name: string; honorific: string | null }>();
  if (!w) return { error: "not_found" };
  const name = hideContacts(`${w.honorific === "Pu" || w.honorific === "Pi" ? `${w.honorific} ` : ""}${w.name}`).trim().slice(0, 60);
  for (let i = 0; i < 5; i++) {
    try {
      const r = await env.DB.prepare(`INSERT INTO certificates (code, writer_id, kind, milestone, count, name, issued_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
        ON CONFLICT (writer_id, kind, milestone) DO NOTHING RETURNING ${CERT_COLS}`).bind(newCode(), writerId, kind, milestone, n, name, now).first<Cert>();
      if (r) return { cert: r };
      const again = await have();
      if (again) return { cert: again };
    } catch (e) { if (!/UNIQUE/i.test(String(e))) throw e; } // a code collision: try another
  }
  throw new Error("certificate code collision");
}

/** GET /review/api/certificates/<code>: what the review page's Certificates card shows. */
async function lookup(pathname: string, method: string, env: Env): Promise<Response | null> {
  const g = /^\/review\/api\/certificates\/([^/]+)$/.exec(pathname);
  if (!g || method !== "GET") return null;
  let raw = g[1]!;
  try { raw = decodeURIComponent(raw); } catch { /* a stray % in the address: look it up as typed */ }
  const code = parseCode(raw);
  const c = code ? await env.DB.prepare("SELECT code, kind, name, milestone, issued_at, revoked_at, revoked_note FROM certificates WHERE code = ?1").bind(code).first<{ code: string; kind: Kind; name: string; milestone: number; issued_at: number; revoked_at: number | null; revoked_note: string | null }>() : null;
  return c ? json({ ...c, code: showCode(c.code), title: TITLE[c.kind] }) : json({ error: "not_found" }, 404);
}

/** POST /review/api/certificates/<code>/revoke {note} and /undo: a reviewer withdraws (or restores) a certificate. */
export async function handleCertificatesReview(pathname: string, method: string, b: Record<string, unknown>, env: Env, email: string, now: number): Promise<Response | null> {
  const found = await lookup(pathname, method, env);
  if (found) return found;
  const m = /^\/review\/api\/certificates\/([^/]+)\/(revoke|undo)$/.exec(pathname);
  if (!m || method !== "POST") return null;
  const code = parseCode(m[1]!);
  if (!code) return json({ error: "not_found" }, 404);
  const note = typeof b.note === "string" ? b.note.trim().slice(0, 300) : "";
  const r = m[2] === "revoke"
    ? await env.DB.prepare("UPDATE certificates SET revoked_at = ?2, revoked_by = ?3, revoked_note = ?4 WHERE code = ?1 AND revoked_at IS NULL").bind(code, now, email.toLowerCase(), note || null).run()
    : await env.DB.prepare("UPDATE certificates SET revoked_at = NULL, revoked_by = NULL, revoked_note = NULL WHERE code = ?1 AND revoked_at IS NOT NULL").bind(code).run();
  if (r.meta.changes) return json({ ok: true });
  return (await env.DB.prepare("SELECT 1 AS x FROM certificates WHERE code = ?1").bind(code).first()) ? json({ ok: true, unchanged: true }) : json({ error: "not_found" }, 404);
}

// ---------------------------------------------------------------------------------------------------- pages

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const dateLine = (ms: number) => { const d = new Date(ms + IST); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
/** The name's font size on the certificate, in cqw (1% of the sheet width), stepping down for long names. */
export const nameSize = (name: string) => (name.length <= 22 ? 6.4 : name.length <= 32 ? 5 : name.length <= 44 ? 4 : 3.2);

function shell(title: string, desc: string, path: string, h1: string, lead: string, main: string, scripts = "", extra = ""): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)} · Paite Daily</title>
<meta name="theme-color" content="#f5f1e8">
<meta name="robots" content="noindex">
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
<link rel="stylesheet" href="/certificates.css">
</head>
<body class="cp blue">
${dtop("")}
<header class="hero"><div class="hero-nav"><a class="back" href="/learn"><span aria-hidden="true">&larr;</span> Learn</a></div><h1>${esc(h1)}</h1><p>${esc(lead)}</p></header>
<main class="gl">
<div class="ln">${main}</div>${extra}
${FOOTER}
</main>
${scripts}<script src="/pwa.js"></script>
<script src="/track.js"></script>
</body></html>`;
}

const page = (s: string, status = 200, cache = "no-store") => new Response(s, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": cache } });
const notFound = () => page(shell("Certificate not found", "No certificate has this code.", "/verify", "Check a certificate", "Type the code printed on the certificate.", `<p class="ct-no">No certificate has this code.</p>${verifyForm()}`), 404);
const verifyForm = () => `<form class="ct-form" action="/verify" method="get"><label for="ct-code">Certificate code</label><input id="ct-code" name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="14" placeholder="XXXXX-XXXXX"><button class="ln-b ln-go" type="submit">Check</button></form>`;

/** The certificate sheet: A4 landscape, scaled with its container (cqw), exact in print. */
export function sheet(c: Pick<Cert, "code" | "kind" | "count" | "name" | "issued_at" | "revoked_at">): string {
  const code = showCode(c.code);
  return `<div class="cert-wrap"><article class="cert${c.revoked_at ? " cert-void" : ""}" aria-label="${esc(TITLE[c.kind])}">
<p class="cert-mark">PAITE DAILY</p>
<h2 class="cert-title">${esc(TITLE[c.kind])}</h2><hr class="cert-rule">
<p class="cert-small">This certifies that</p>
<p class="cert-name" style="font-size:${nameSize(c.name)}cqw">${esc(c.name)}</p>
<p class="cert-for">${esc(reason(c.kind, c.count))}</p>
<p class="cert-quiet">Paite Daily is a free, open record of the Paite language, built by the Paite community.</p>
<div class="cert-foot"><span>Issued ${esc(dateLine(c.issued_at))}</span><span>paite.lamkalabs.com</span><span>Check: paite.lamkalabs.com/verify/<b class="cert-code">${code}</b></span></div>
${c.revoked_at ? `<p class="cert-stamp">Withdrawn</p>` : ""}
</article></div>`;
}

async function byCode(env: Env, code: string): Promise<Cert | null> {
  return env.DB.prepare(`SELECT ${CERT_COLS} FROM certificates WHERE code = ?1`).bind(code).first<Cert>();
}

function verifyPage(c: Cert): string {
  const code = showCode(c.code);
  const head = c.revoked_at ? `<p class="ct-ok ct-bad">This certificate was withdrawn on ${esc(dateLine(c.revoked_at))}.</p>` : `<p class="ct-ok">This certificate is real.</p>`;
  return shell(`Certificate ${code}`, "Check a Paite Daily certificate.", `/verify/${code}`, "Check a certificate", code, `${head}
<dl class="ct-dl"><dt>Name</dt><dd>${esc(c.name)}</dd><dt>Certificate</dt><dd>${esc(TITLE[c.kind])}</dd><dt>Number</dt><dd>${c.count}</dd><dt>Issued</dt><dd>${esc(dateLine(c.issued_at))}</dd></dl>
<p><a class="ln-b" href="/certificates/${code}">View the certificate</a></p>`);
}

function certPage(c: Cert): string {
  const code = showCode(c.code);
  return shell(`${TITLE[c.kind]} · ${c.name}`, "A Paite Daily certificate.", `/certificates/${code}`, TITLE[c.kind], "A printable certificate, with a code anyone can check.",
    `<div class="cert-bar"><button type="button" class="ln-b ln-go" id="ct-print">Print or save as PDF</button><button type="button" class="ln-b" id="ct-copy" data-url="${SITE}/verify/${code}">Copy check link</button><span class="dy-st" id="ct-st" role="status" aria-live="polite"></span></div>${sheet(c)}`,
    '<script src="/certificates.js"></script>');
}

async function myPage(req: Request, env: Env, now: number): Promise<Response> {
  const me = await accountSession(req, env, now);
  if (!me) return page(shell("Certificates", "Certificates for work a Paite speaker has checked.", "/certificates", "Certificates", "Every certificate counts only work a Paite speaker has checked.",
    '<div class="signin-card ct-signin"><p>Sign in to see your certificates.</p><a class="primary" href="/signin?next=%2Fcertificates">Sign in</a></div>'));
  const [counts, rows] = await Promise.all([
    countFor(env, me.writerId, KINDS, now),
    env.DB.prepare(`SELECT ${CERT_COLS} FROM certificates WHERE writer_id = ?1 ORDER BY milestone LIMIT 50`).bind(me.writerId).all<Cert>(),
  ]);
  const has = (k: Kind) => rows.results.filter((r) => r.kind === k);
  const blocks = KINDS.filter((k) => (counts[k] ?? 0) > 0 || has(k).length).map((k) => {
    const n = counts[k] ?? 0, next = nextMilestone(k, n), done = has(k);
    const pending = reached(k, n).filter((m) => !done.some((d) => d.milestone === m));
    const items = [...pending.map((m) => ({ m, html: `<button type="button" class="ln-b ln-go ct-issue" data-kind="${k}" data-m="${m}">Issue</button>` })),
      ...done.map((d) => ({ m: d.milestone, html: `${d.revoked_at ? '<small class="ct-w">Withdrawn</small> ' : ""}<a class="ln-b" href="/certificates/${showCode(d.code)}">View</a>` }))]
      .sort((a, b) => a.m - b.m).map((i) => `<li><span>${i.m}</span>${i.html}</li>`).join("");
    const pct = next ? Math.round((n / next) * 100) : 100;
    return { pending: pending.length, html: `<section class="ct-kind"><h2>${LABEL[k]}</h2>
<p class="ct-n"><b>${n}</b> ${next ? `of ${next}` : "· all milestones reached"}</p>
<div class="gp-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${next ?? n}" aria-valuenow="${n}" aria-label="${LABEL[k]} progress"><span style="width:${pct}%"></span></div>
${items ? `<ul class="ct-list">${items}</ul>` : ""}</section>` };
  }).sort((a, b) => (b.pending > 0 ? 1 : 0) - (a.pending > 0 ? 1 : 0));
  const body = blocks.length ? blocks.map((b) => b.html).join("") : '<p class="empty">Nothing to show yet. Add a sentence or a word, and it will count here once a Paite speaker has checked it.</p>';
  return page(shell("Certificates", "Certificates for work a Paite speaker has checked.", "/certificates", "Certificates", "Every certificate counts only work a Paite speaker has checked.", `${body}<p class="dy-st" id="ct-st" role="status" aria-live="polite"></p>`, '<script src="/certificates.js"></script>'));
}

/** Pages: /certificates, /certificates/<code>, /verify, /verify/<code>. API: POST /api/certificates/issue {kind, milestone}. Null when not ours. */
export async function handleCertificates(req: Request, env: Env, now: number): Promise<Response | null> {
  const url = new URL(req.url), { pathname } = url;
  if (pathname === "/api/certificates/issue") {
    if (req.method !== "POST") return json({ error: "not_found" }, 404);
    const from = req.headers.get("Origin");
    if (from !== null && from !== url.origin) return json({ error: "cross_site" }, 403);
    const me = await accountSession(req, env, now);
    if (!me) return json({ error: "sign_in" }, 401);
    let b: Record<string, unknown> = {};
    try { const j = await req.json(); if (j && typeof j === "object") b = j as Record<string, unknown>; } catch {}
    const kind = KINDS.find((k) => k === b.kind);
    if (!kind || typeof b.milestone !== "number" || !MILESTONES[kind].includes(b.milestone)) return json({ error: "bad_request" }, 400);
    const r = await issue(env, me.writerId, kind, b.milestone, now);
    if ("error" in r) return json({ error: r.error }, r.error === "not_earned" ? 409 : r.error === "not_found" ? 404 : 403);
    return json({ ok: true, code: showCode(r.cert.code), url: `/certificates/${showCode(r.cert.code)}` });
  }
  if (req.method !== "GET") return null;
  if (pathname === "/certificates" || pathname === "/certificates/") return myPage(req, env, now);
  if (pathname === "/verify" || pathname === "/verify/") {
    const q = url.searchParams.get("code");
    if (q !== null) { const c = parseCode(q); return c ? new Response(null, { status: 302, headers: { location: `/verify/${showCode(c)}` } }) : notFound(); }
    return page(shell("Check a certificate", "Check that a Paite Daily certificate is real.", "/verify", "Check a certificate", "Type the code printed on the certificate.", verifyForm()), 200, "public, max-age=300");
  }
  const m = /^\/(certificates|verify)\/([^/]{1,40})$/.exec(pathname);
  if (!m) return null;
  const code = parseCode(m[2]!);
  const c = code ? await byCode(env, code) : null;
  if (!c) return notFound();
  return page(m[1] === "verify" ? verifyPage(c) : certPage(c), 200, "public, max-age=300");
}
