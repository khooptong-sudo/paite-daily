import { mail } from "./apply";
import { recordConsent, TERMS } from "./consent";
import { esc } from "./contributors";
import { requireContributor } from "./contributor";
import { dtop } from "./dtop";
import { toBase64Utf8 } from "./export";
import { FOOTER } from "./footer";
import { ownBinds, ownSql, type Me } from "./own";
import { hideContacts } from "./privacy";
import { undo } from "./reviewdb";
import { cleanText, isId, normaliseEnglish } from "./text";
import { json, type Deps, type Env } from "./types";
import { limited, note } from "./writings";

// Mistakes welcome (plans/050-mistakes-welcome.md). A signed-in learner writes an English sentence and their own Paite attempt;
// a reviewer corrects it and says why. A corrected or right attempt also becomes a verified pair (sentences source 'attempt',
// an answers row, a reviews 'accept' row), so it exports like every verified pair. Nothing here uses AI.

const SITE = "https://paite.lamkalabs.com";
const DAY = 24 * 3_600_000;
const fail = (error: string, status = 400) => json({ error }, status);
const SIGN_IN = () => json({ error: "sign_in", message: "Please sign in." }, 401);
const body = async (req: Request): Promise<Record<string, unknown>> => { try { const b = await req.json(); return b && typeof b === "object" ? (b as Record<string, unknown>) : {}; } catch { return {}; } };

// ---------------------------------------------------------------------------------------------------- learner routes

export async function handleAttempts(req: Request, env: Env, deps: Deps): Promise<Response | null> {
  const url = new URL(req.url), { pathname } = url, now = deps.now();
  const get = req.method === "GET", post = req.method === "POST";
  if (pathname === "/try" && get) return page(renderTry());
  if (!pathname.startsWith("/api/try")) return null;
  if (post && req.headers.get("Origin") !== null && req.headers.get("Origin") !== url.origin) return fail("cross_site", 403);

  if (pathname === "/api/try/recent" && get) {
    const { results } = await env.DB.prepare("SELECT attempt, corrected, note FROM learner_attempts WHERE status = 'corrected' AND note IS NOT NULL ORDER BY id DESC LIMIT 10").all<{ attempt: string; corrected: string; note: string }>();
    return json({ items: results.map((r) => ({ attempt: hideContacts(r.attempt), corrected: hideContacts(r.corrected), note: hideContacts(r.note) })) }, 200, "public, max-age=60");
  }

  const who = await requireContributor(req, env, now);
  if (!who) return SIGN_IN();

  if (pathname === "/api/try/mine" && get) {
    const { results } = await env.DB.prepare("SELECT id, english, attempt, status, corrected, english_final, note FROM learner_attempts WHERE writer_id = ?1 AND status <> 'withdrawn' ORDER BY id DESC LIMIT 100")
      .bind(who.writerId).all<{ id: number; english: string; attempt: string; status: string; corrected: string | null; english_final: string | null; note: string | null }>();
    await env.DB.prepare("UPDATE learner_attempts SET seen_at = ?2 WHERE writer_id = ?1 AND status IN ('corrected', 'correct') AND seen_at IS NULL").bind(who.writerId, now).run();
    const w = await env.DB.prepare("SELECT 1 AS x FROM writers WHERE id = ?1 AND email IS NOT NULL AND email_verified_at IS NOT NULL").bind(who.writerId).first();
    return json({ canEmail: !!w, items: results.map((r) => ({ id: r.id, english: r.english, attempt: r.attempt, status: r.status, corrected: r.corrected, englishFinal: r.english_final, note: r.note })) }, 200, "no-store");
  }

  if (!post) return fail("not_found", 404);

  if (pathname === "/api/try") {
    const b = await body(req);
    const english = cleanText(b.english, 300), attempt = cleanText(b.attempt, 300);
    if (!english || !attempt || english.length < 2 || attempt.length < 2) return fail("bad_request");
    if (normaliseEnglish(english) === normaliseEnglish(attempt)) return json({ error: "same", message: "Please write your try in Paite, not English." }, 400);
    if (await limited(env, `try:${who.writerId}`, 10, DAY, now)) return json({ error: "slow_down", message: "You have sent ten tries today. Please try again tomorrow." }, 429);
    await note(env, [`try:${who.writerId}`], now);
    const r = await env.DB.batch([
      env.DB.prepare(`INSERT INTO learner_attempts (writer_id, english, attempt, email_me, created_at)
        SELECT ?1, ?2, ?3, CASE WHEN ?4 = 1 AND EXISTS (SELECT 1 FROM writers WHERE id = ?1 AND email IS NOT NULL AND email_verified_at IS NOT NULL) THEN 1 ELSE 0 END, ?5`)
        .bind(who.writerId, english, attempt, b.emailMe === true ? 1 : 0, now),
      recordConsent(env, { kind: "learner_attempt", who: "writer:" + who.writerId, whoName: who.name, licence: "CC-BY-4.0", terms: TERMS.learnerAttempt, method: "notice", at: now }),
    ]);
    return json({ ok: true, id: r[0].meta.last_row_id });
  }

  const w = /^\/api\/try\/(\d{1,10})\/withdraw$/.exec(pathname);
  if (w) {
    const r = await env.DB.prepare("UPDATE learner_attempts SET status = 'withdrawn' WHERE id = ?1 AND writer_id = ?2 AND status = 'pending'").bind(Number(w[1]), who.writerId).run();
    return r.meta.changes ? json({ ok: true }) : fail("not_found", 404);
  }
  return fail("not_found", 404);
}

// ---------------------------------------------------------------------------------------------------- review

const OWN = () => json({ error: "own_submission", message: "This is your own submission. Another reviewer will check it." }, 409);
const OWN_SQL = (a: string) => ownSql(`${a}.writer_id`, "w.name", `datetime(${a}.created_at / 1000, 'unixepoch')`, { e: 1, n: 2, o: 3, t: 4 });

/** /review/api/attempts... Null when the path is not an attempts path. Every route is for a signed-in reviewer (review.ts checked). */
export async function handleAttemptsReview(req: Request, pathname: string, b: Record<string, unknown>, env: Env, email: string, me: Me): Promise<Response | null> {
  if (!pathname.startsWith("/review/api/attempts/")) return null;
  const sub = pathname.slice("/review/api/attempts".length), lower = email.toLowerCase(), now = me.now;

  if (req.method === "GET") {
    if (sub === "/waiting") {
      const r = await env.DB.prepare(`SELECT count(*) AS n FROM learner_attempts a JOIN writers w ON w.id = a.writer_id WHERE a.status = 'pending' AND NOT ${OWN_SQL("a")}`).bind(...ownBinds(me)).first<{ n: number }>();
      return json({ n: r!.n });
    }
    if (sub === "/queue") {
      const { results } = await env.DB.prepare(
        `SELECT a.id, a.english, a.attempt, a.created_at FROM learner_attempts a JOIN writers w ON w.id = a.writer_id WHERE a.status = 'pending' AND NOT ${OWN_SQL("a")} ORDER BY a.id LIMIT 20`,
      ).bind(...ownBinds(me)).all<{ id: number; english: string; attempt: string; created_at: number }>();
      return json({ items: results.map((r) => ({ id: r.id, english: r.english, attempt: r.attempt, sentAt: r.created_at })), waiting: results.length });
    }
    return fail("not_found", 404);
  }
  if (req.method !== "POST" || !isId(b.id)) return fail(req.method === "POST" ? "bad_request" : "not_found", req.method === "POST" ? 400 : 404);
  const id = b.id;
  const a = await env.DB.prepare("SELECT id, writer_id, attempt, english, status, reviewed_by, sentence_id, review_id FROM learner_attempts WHERE id = ?1")
    .bind(id).first<{ id: number; writer_id: number; attempt: string; english: string; status: string; reviewed_by: string | null; sentence_id: number | null; review_id: number | null }>();
  if (!a) return fail("not_found", 404);

  if (sub === "/decide") {
    const action = b.action as string;
    if (!["correct", "right", "not_taken"].includes(action)) return fail("bad_request");
    const blank = b.note === undefined || b.note === null || (typeof b.note === "string" && !b.note.trim());
    const text = blank ? null : cleanText(b.note, 500);
    if (!blank && !text) return fail("bad_request");
    if (action !== "right" && (!text || text.length < 5)) return json({ error: "note_required", message: "Please add a short, kind note (at least 5 letters)." }, 400);
    let corrected: string | null = null, englishFinal: string | null = null;
    if (action !== "not_taken") {
      corrected = action === "right" ? a.attempt : cleanText(b.corrected, 300);
      if (!corrected || corrected.length < 2 || (action === "correct" && corrected === a.attempt)) return json({ error: "bad_request", message: "Write the corrected Paite sentence." }, 400);
      englishFinal = b.english === undefined || b.english === "" ? a.english : cleanText(b.english, 300);
      if (!englishFinal || englishFinal.length < 2) return fail("bad_request");
    }
    if (!me.owner && (await env.DB.prepare(`SELECT 1 AS x FROM learner_attempts a JOIN writers w ON w.id = a.writer_id WHERE a.id = ?5 AND ${OWN_SQL("a")}`).bind(...ownBinds(me), id).first())) return OWN();
    const status = action === "correct" ? "corrected" : action === "right" ? "correct" : "not_taken";
    const stmts = [env.DB.prepare("UPDATE learner_attempts SET status = ?2, corrected = ?3, english_final = ?4, note = ?5, reviewed_by = ?6, reviewed_at = ?7 WHERE id = ?1 AND status = 'pending'")
      .bind(id, status, corrected, englishFinal, text, lower, now)];
    if (englishFinal) {
      // The verified pair, in the same batch: each statement runs only if the one before changed a row.
      const key = normaliseEnglish(englishFinal);
      stmts.push(
        env.DB.prepare(`INSERT INTO sentences (english, english_key, source, status, answer_count)
          SELECT ?1, CASE WHEN EXISTS (SELECT 1 FROM sentences WHERE english_key = ?2) THEN ?2 || ' #try' || ?3 ELSE ?2 END, 'attempt', 'verified', 1 WHERE changes() > 0`).bind(englishFinal, key, id),
        env.DB.prepare(`INSERT INTO answers (sentence_id, paite, register, phone_id, contributor_name, writer_id, status)
          SELECT last_insert_rowid(), ?1, 'both', 'writer:' || ?2, NULL, ?2, 'accepted' WHERE changes() > 0`).bind(a.attempt, a.writer_id),
        env.DB.prepare(`INSERT INTO reviews (sentence_id, reviewer_email, decision, accepted_answer_id, final_paite, register, note, answer_ids)
          SELECT sentence_id, ?1, 'accept', id, ?2, 'both', ?3, '[' || id || ']' FROM answers WHERE id = last_insert_rowid() AND changes() > 0`).bind(lower, corrected, text),
        env.DB.prepare(`UPDATE learner_attempts SET review_id = last_insert_rowid(), sentence_id = (SELECT sentence_id FROM reviews WHERE id = last_insert_rowid())
          WHERE id = ?1 AND review_id IS NULL AND status = ?2 AND reviewed_by = ?3 AND reviewed_at = ?4 AND changes() > 0`).bind(id, status, lower, now),
      );
    }
    const res = await env.DB.batch(stmts);
    if (!res[0].meta.changes) return fail("not_found", 404);
    await emailOnce(env, id, now);
    return json({ ok: true });
  }

  if (sub === "/undo") {
    if (!["corrected", "correct", "not_taken"].includes(a.status) || (!me.owner && (a.reviewed_by ?? "").toLowerCase() !== lower)) return fail("nothing_to_undo", 404);
    if (a.review_id) {
      const u = await undo(env.DB, a.review_id, lower, !!me.owner);
      if (u !== "ok") return json({ error: "nothing_to_undo", message: u === "exported" ? "This pair is already published, so it cannot be undone here." : "Nothing to undo." }, 409);
    }
    // The pair goes away: the sentence is retired and its answer rejected, so it is not offered for review a second time.
    await env.DB.batch([
      env.DB.prepare("UPDATE sentences SET status = 'retired' WHERE id = ?1 AND source = 'attempt'").bind(a.sentence_id ?? 0),
      env.DB.prepare("UPDATE answers SET status = 'rejected' WHERE sentence_id = ?1 AND (SELECT source FROM sentences WHERE id = ?1) = 'attempt'").bind(a.sentence_id ?? 0),
      env.DB.prepare("UPDATE learner_attempts SET status = 'pending', corrected = NULL, english_final = NULL, note = NULL, reviewed_by = NULL, reviewed_at = NULL, sentence_id = NULL, review_id = NULL, seen_at = NULL WHERE id = ?1").bind(id),
    ]);
    return json({ ok: true });
  }
  return fail("not_found", 404);
}

/** One email when the learner ticked the box and has a verified address. Claimed first, so it never goes twice. */
async function emailOnce(env: Env, id: number, now: number): Promise<void> {
  const c = await env.DB.prepare("UPDATE learner_attempts SET emailed_at = ?2 WHERE id = ?1 AND email_me = 1 AND emailed_at IS NULL AND status <> 'pending'").bind(id, now).run();
  if (!c.meta.changes) return;
  const w = await env.DB.prepare("SELECT w.email FROM learner_attempts a JOIN writers w ON w.id = a.writer_id WHERE a.id = ?1 AND w.email IS NOT NULL AND w.email_verified_at IS NOT NULL").bind(id).first<{ email: string }>();
  if (w && (await mail(env, w.email, "A Paite speaker checked your sentence", `A Paite speaker checked your sentence on Paite Daily:\n${SITE}/try#mine\n`))) return;
  await env.DB.prepare("UPDATE learner_attempts SET emailed_at = NULL WHERE id = ?1").bind(id).run();
}

// ---------------------------------------------------------------------------------------------------- dataset

/** learners/attempts.jsonl: corrected and right attempts, no names, no writer ids. Withdrawn and undone ones are back to pending or gone. */
export async function attemptsManifest(env: Env): Promise<string> {
  const { results } = await env.DB.prepare(
    "SELECT id, english, english_final, attempt, corrected, note, status, reviewed_at FROM learner_attempts WHERE status IN ('corrected', 'correct') ORDER BY id",
  ).all<{ id: number; english: string; english_final: string | null; attempt: string; corrected: string; note: string | null; status: string; reviewed_at: number | null }>();
  const lines = results.map((r) => JSON.stringify({
    id: `attempt:${r.id}`, english: hideContacts(r.english_final ?? r.english), attempt: hideContacts(r.attempt), corrected: hideContacts(r.corrected),
    note: r.note ? hideContacts(r.note) : null, status: r.status, date: new Date(r.reviewed_at ?? 0).toISOString().slice(0, 10), licence: "CC-BY-4.0",
  }));
  return lines.length ? lines.join("\n") + "\n" : "";
}

/** Nightly: write learners/attempts.jsonl to the dataset repo when it changed. Null when nothing changed or nothing was ever shared. */
export async function exportAttempts(env: Env, fetcher: typeof fetch): Promise<{ attempts: number } | null> {
  const content = await attemptsManifest(env);
  const b64 = toBase64Utf8(content);
  const url = `https://api.github.com/repos/${env.CORPUS_REPO}/contents/learners/attempts.jsonl`;
  const head = { authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: "application/vnd.github+json", "user-agent": "paite-daily" };
  if (!content && !(await env.DB.prepare("SELECT 1 AS x FROM learner_attempts WHERE status IN ('corrected', 'correct') OR reviewed_at IS NOT NULL LIMIT 1").first())) return null;
  const cur = await fetcher(`${url}?ref=${encodeURIComponent(env.CORPUS_BRANCH)}`, { headers: head, signal: AbortSignal.timeout(15_000) });
  if (!cur.ok && cur.status !== 404) throw new Error(`GitHub GET learners/attempts.jsonl ${cur.status}`);
  const old = cur.ok ? ((await cur.json()) as { sha?: string; content?: string }) : {};
  if ((old.content ?? "").replace(/\s/g, "") === b64 || (!cur.ok && !content)) return null;
  const res = await fetcher(url, { method: "PUT", headers: { ...head, "content-type": "application/json" }, body: JSON.stringify({ message: "learners: update attempts.jsonl", content: b64, branch: env.CORPUS_BRANCH, sha: old.sha }), signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`GitHub PUT learners/attempts.jsonl ${res.status}`);
  return { attempts: content ? content.trim().split("\n").length : 0 };
}

// ---------------------------------------------------------------------------------------------------- page

const page = (s: string) => new Response(s, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=300" } });

export function renderTry(): string {
  const desc = "Try writing a sentence in Paite. A Paite speaker corrects it kindly and tells you why.";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Mistakes welcome · Paite Daily</title>
<meta name="theme-color" content="#f5f1e8">
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${SITE}/try">
<meta property="og:site_name" content="Paite Daily">
<meta property="og:type" content="website">
<meta property="og:url" content="${SITE}/try">
<meta property="og:title" content="Mistakes welcome · Paite Daily">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${SITE}/og.png?v=4">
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
<link rel="stylesheet" href="/elder.css">
<link rel="stylesheet" href="/try.css">
</head>
<body class="cp blue">
${dtop("try")}
<header class="hero"><div class="hero-nav"><a class="back" href="/" data-back><span aria-hidden="true">&larr;</span> Back</a></div><h1>Mistakes welcome</h1><p>Try writing a sentence in Paite. A Paite speaker corrects it kindly and tells you why.</p></header>
<main class="gl">
<div class="dy-wrap elder">
<section class="dy" id="send" aria-labelledby="send-h"><h2 class="dy-l" id="send-h">Your try</h2>
<form id="try-form" autocomplete="off"><label class="el-l" for="try-en">What do you want to say? (English)</label><input id="try-en" name="english" type="text" minlength="2" maxlength="300" required>
<label class="el-l" for="try-pai">Your try in Paite</label><input id="try-pai" name="attempt" type="text" lang="pck" minlength="2" maxlength="300" required>
<label class="el-opt" id="try-mail" hidden><input type="checkbox" id="try-email"><span>Email me when it is checked</span></label>
<p class="el-note">${esc(TERMS.learnerAttempt)}</p>
<button type="submit" class="el-go">Send</button></form>
<p class="dy-st" id="try-st" role="status" aria-live="polite"></p><div id="try-card"></div></section>
<section class="dy" id="mine" hidden aria-labelledby="mine-h"><h2 class="dy-l" id="mine-h">Your tries</h2><div id="mine-list"></div></section>
<section class="dy" id="recent" hidden aria-labelledby="recent-h"><h2 class="dy-l" id="recent-h">Recent corrections</h2><div id="recent-list"></div></section>
<p class="el-help"><a href="/learn">Learn a little Paite every day</a> · <a href="/say">Not sure how to say it? Look it up</a></p>
<noscript><p class="el-note">This page needs JavaScript.</p></noscript>
</div>
${FOOTER}
</main>
<script src="/try.js"></script>
<script src="/back.js"></script>
<script src="/pwa.js"></script>
<script src="/track.js"></script>
</body></html>`;
}
