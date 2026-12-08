import { isOwner } from "./access";
import { mail } from "./apply";
import { recordConsent, TERMS } from "./consent";
import { esc } from "./contributors";
import { requireContributor } from "./contributor";
import { dtop } from "./dtop";
import { toBase64Utf8 } from "./export";
import { FOOTER } from "./footer";
import { TYPES, streamPart } from "./oral";
import { ownBinds, ownSql, type Me } from "./own";
import { hideContacts } from "./privacy";
import { cleanText, isId } from "./text";
import { json, type Deps, type Env } from "./types";
import { limited, note } from "./writings";

// Ask an Elder (plans/048-ask-an-elder.md). A signed-in learner asks a question; reviewers check it; a Paite speaker answers with a
// voice note; a reviewer listens, types the Paite and accepts. The asker is never shown on a public page or API. Nothing here uses AI.

const SITE = "https://paite.lamkalabs.com";
const HOUR = 3_600_000, DAY = 24 * HOUR;
const MAX_ANSWERS = 3, PAGE = 20;
const MIN_BYTES = 1000, MAX_BYTES = 3 * 1024 * 1024, MIN_MS = 2000, MAX_MS = 120_000;
/** What an elder agrees to: open answers go to the datasets; wiki answers are only heard on the site. */
const ELDER_CHOICES = {
  open: { licence: "CC-BY-4.0", terms: TERMS.elderOpen },
  wiki: { licence: "permission:listen-on-paite-daily", terms: TERMS.elderWiki },
} as const;
const fail = (error: string, status = 400) => json({ error }, status);
const SIGN_IN = () => json({ error: "sign_in", message: "Please sign in." }, 401);

type Answer = { id: number; audio: string; transcript: string; name: string | null; durationMs: number };

/** The accepted answers of some questions, keyed by question id. The elder's name only when they chose to show it. */
async function acceptedFor(env: Env, ids: number[]): Promise<Map<number, Answer[]>> {
  const out = new Map<number, Answer[]>();
  if (!ids.length) return out;
  const { results } = await env.DB.prepare(
    `SELECT a.id, a.question_id, a.transcript, a.duration_ms, CASE WHEN a.show_name = 1 AND w.deleted_at IS NULL THEN w.name END AS name
       FROM elder_answers a JOIN writers w ON w.id = a.writer_id
      WHERE a.status = 'accepted' AND a.question_id IN (SELECT value FROM json_each(?1)) ORDER BY a.id`,
  ).bind(JSON.stringify(ids)).all<{ id: number; question_id: number; transcript: string | null; duration_ms: number; name: string | null }>();
  for (const r of results) {
    const list = out.get(r.question_id) ?? [];
    list.push({ id: r.id, audio: `/audio/elder/${r.id}`, transcript: hideContacts(r.transcript ?? ""), name: r.name, durationMs: r.duration_ms });
    out.set(r.question_id, list);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------- public and account routes

export async function handleElder(req: Request, env: Env, deps: Deps): Promise<Response | null> {
  const url = new URL(req.url), { pathname } = url, now = deps.now();
  const get = req.method === "GET", post = req.method === "POST";

  if (pathname === "/elder" && get) return page(renderElder());
  if (pathname === "/elder/answer" && get) return page(renderElderAnswer());
  const q = /^\/elder\/(\d{1,10})$/.exec(pathname);
  if (q && get) { const p = await renderQuestion(env, Number(q[1])); return p ? page(p) : null; }
  const au = /^\/audio\/elder\/(\d{1,10})$/.exec(pathname);
  if (au && get) {
    const r = await env.DB.prepare("SELECT r2_key FROM elder_answers WHERE id = ?1 AND status = 'accepted'").bind(Number(au[1])).first<{ r2_key: string }>();
    return r ? streamPart(req, env, r.r2_key, "public, max-age=3600") : fail("not_found", 404);
  }
  if (!pathname.startsWith("/api/elder/")) return null;

  const from = req.headers.get("Origin");
  if (post && from !== null && from !== url.origin) return fail("cross_site", 403);

  if (pathname === "/api/elder/answered" && get) {
    const before = Number(url.searchParams.get("before"));
    const { results } = await env.DB.prepare(
      `SELECT q.id, q.text FROM elder_questions q WHERE q.status IN ('open', 'closed') AND (?1 = 0 OR q.id < ?1)
          AND EXISTS (SELECT 1 FROM elder_answers a WHERE a.question_id = q.id AND a.status = 'accepted') ORDER BY q.id DESC LIMIT ${PAGE + 1}`,
    ).bind(isId(before) ? before : 0).all<{ id: number; text: string }>();
    const rows = results.slice(0, PAGE), have = await acceptedFor(env, rows.map((r) => r.id));
    return json({ items: rows.map((r) => ({ id: r.id, text: hideContacts(r.text), answers: have.get(r.id) ?? [] })), more: results.length > PAGE }, 200, "public, max-age=60");
  }

  const who = await requireContributor(req, env, now);
  if (!who) return SIGN_IN();

  if (pathname === "/api/elder/mine" && get) {
    const { results } = await env.DB.prepare("SELECT id, text, status, review_note, created_at FROM elder_questions WHERE writer_id = ?1 ORDER BY id DESC LIMIT 100")
      .bind(who.writerId).all<{ id: number; text: string; status: string; review_note: string | null; created_at: number }>();
    const have = await acceptedFor(env, results.map((r) => r.id));
    return json({ items: results.map((r) => ({ id: r.id, text: hideContacts(r.text), status: r.status, note: r.status === "rejected" ? r.review_note : null, askedAt: r.created_at, answers: have.get(r.id) ?? [] })) }, 200, "no-store");
  }

  if (pathname === "/api/elder/open" && get) {
    const { results } = await env.DB.prepare(
      `SELECT q.id, q.text, (SELECT count(*) FROM elder_answers a WHERE a.question_id = q.id AND a.status = 'accepted') AS n,
              EXISTS (SELECT 1 FROM elder_answers m WHERE m.question_id = q.id AND m.writer_id = ?1 AND m.status = 'pending') AS sent
         FROM elder_questions q WHERE q.status = 'open' AND q.writer_id != ?1 AND n < ${MAX_ANSWERS} ORDER BY n, q.id LIMIT 30`,
    ).bind(who.writerId).all<{ id: number; text: string; n: number; sent: number }>();
    return json({ items: results.map((r) => ({ id: r.id, text: hideContacts(r.text), sent: !!r.sent })) }, 200, "no-store");
  }

  if (!post) return fail("not_found", 404);

  if (pathname === "/api/elder/ask") {
    let b: Record<string, unknown> = {};
    try { const j = await req.json(); if (j && typeof j === "object") b = j as Record<string, unknown>; } catch { /* empty */ }
    const text = cleanText(b.text, 300);
    if (!text || text.length < 5) return fail("bad_request");
    if (await limited(env, `elder-ask:${who.writerId}`, 3, DAY, now)) return json({ error: "slow_down", message: "You have asked three questions today. Please try again tomorrow." }, 429);
    await note(env, [`elder-ask:${who.writerId}`], now);
    const r = await env.DB.prepare("INSERT INTO elder_questions (writer_id, text, created_at) VALUES (?1, ?2, ?3) RETURNING id").bind(who.writerId, text, now).first<{ id: number }>();
    return json({ ok: true, id: r!.id });
  }

  if (pathname === "/api/elder/answer") {
    const qid = Number(url.searchParams.get("q"));
    const mime = (req.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    const ms = Number(req.headers.get("X-Duration") ?? ""), choice = req.headers.get("X-Consent") ?? "", show = req.headers.get("X-Show-Name");
    if (!isId(qid) || !TYPES.includes(mime) || !Number.isInteger(ms) || ms < MIN_MS || ms > MAX_MS || (choice !== "open" && choice !== "wiki") || (show !== "1" && show !== "0")) return fail("bad_request");
    if (Number(req.headers.get("content-length")) > MAX_BYTES) return fail("too_large", 413);
    let draft: string | null = null;
    const dh = req.headers.get("X-Draft");
    if (dh) {
      try { draft = cleanText(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(Uint8Array.from(atob(dh), (c) => c.charCodeAt(0))), 1000); } catch { return fail("bad_request"); }
      if (!draft) return fail("bad_request");
    }
    const open = await env.DB.prepare(
      `SELECT q.writer_id, (SELECT count(*) FROM elder_answers a WHERE a.question_id = q.id AND a.status = 'accepted') AS n,
              (SELECT count(*) FROM elder_answers a WHERE a.question_id = q.id AND a.writer_id = ?2 AND a.status = 'pending') AS mine
         FROM elder_questions q WHERE q.id = ?1 AND q.status = 'open'`,
    ).bind(qid, who.writerId).first<{ writer_id: number; n: number; mine: number }>();
    if (!open || open.n >= MAX_ANSWERS) return fail("not_found", 404);
    if (open.writer_id === who.writerId) return json({ error: "own_question", message: "This is your own question. Another Paite speaker will answer it." }, 403);
    if (open.mine) return json({ error: "already_sent", message: "You already sent an answer to this question. A reviewer will listen to it." }, 409);
    if (await limited(env, `elder-ans:${who.writerId}`, 5, HOUR, now)) return json({ error: "slow_down", message: "Too many answers just now. Please try again later." }, 429);
    const body = await req.arrayBuffer();
    if (body.byteLength > MAX_BYTES) return fail("too_large", 413);
    if (body.byteLength < MIN_BYTES) return fail("bad_request");
    await note(env, [`elder-ans:${who.writerId}`], now);
    const key = `elder/${qid}/${crypto.randomUUID()}.${mime.split("/")[1]}`;
    await env.AUDIO.put(key, body, { httpMetadata: { contentType: mime } });
    const c = ELDER_CHOICES[choice];
    const r = await env.DB.batch([
      env.DB.prepare("INSERT INTO elder_answers (question_id, writer_id, r2_key, mime, bytes, duration_ms, consent_choice, show_name, draft, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)")
        .bind(qid, who.writerId, key, mime, body.byteLength, ms, choice, show === "1" ? 1 : 0, draft, now),
      recordConsent(env, { kind: "elder_answer", who: "writer:" + who.writerId, whoName: who.name, licence: c.licence, terms: c.terms, method: "checkbox", evidence: "Chose this when sending the answer", at: now }),
    ]);
    return json({ ok: true, id: r[0].meta.last_row_id });
  }
  return fail("not_found", 404);
}

// ---------------------------------------------------------------------------------------------------- review

type Q = { id: number; text: string; status: string; writer_id: number; first_answer_at: number | null };
type A = { id: number; question_id: number; status: string; transcript: string | null; show_name: number; consent_choice: string };

/** /review/api/elder... Null when the path is not an elder path. Every route is for a signed-in reviewer (review.ts checked). */
export async function handleElderReview(req: Request, pathname: string, b: Record<string, unknown>, env: Env, email: string, me: Me): Promise<Response | null> {
  if (!pathname.startsWith("/review/api/elder/")) return null;
  const sub = pathname.slice("/review/api/elder".length), lower = email.toLowerCase(), now = me.now;
  const S = { e: 1, n: 2, o: 3, t: 4 };
  const ownQ = (a: string) => ownSql(`${a}.writer_id`, "w.name", `datetime(${a}.created_at / 1000, 'unixepoch')`, S);
  const NOT_OWN_Q = `NOT ${ownQ("q")}`, NOT_OWN_A = `NOT ${ownQ("a")}`;
  const OWN = () => json({ error: "own_submission", message: "This is your own submission. Another reviewer will check it." }, 409);

  if (req.method === "GET") {
    if (sub === "/waiting") {
      const r = await env.DB.prepare(
        `SELECT (SELECT count(*) FROM elder_questions q JOIN writers w ON w.id = q.writer_id WHERE q.status = 'pending' AND ${NOT_OWN_Q}) AS questions,
                (SELECT count(*) FROM elder_answers a JOIN writers w ON w.id = a.writer_id WHERE a.status = 'pending' AND ${NOT_OWN_A}) AS answers`,
      ).bind(...ownBinds(me)).first<{ questions: number; answers: number }>();
      return json(r);
    }
    if (sub === "/questions") {
      const { results } = await env.DB.prepare(
        `SELECT q.id, q.text, q.created_at FROM elder_questions q JOIN writers w ON w.id = q.writer_id WHERE q.status = 'pending' AND ${NOT_OWN_Q} ORDER BY q.id LIMIT 20`,
      ).bind(...ownBinds(me)).all<{ id: number; text: string; created_at: number }>();
      return json({ items: results.map((r) => ({ id: r.id, text: r.text, askedAt: r.created_at })), waiting: results.length });
    }
    if (sub === "/answers") {
      const { results } = await env.DB.prepare(
        `SELECT a.id, a.question_id, q.text AS question, a.draft, a.transcript, a.consent_choice, a.show_name, a.duration_ms, w.name
           FROM elder_answers a JOIN elder_questions q ON q.id = a.question_id JOIN writers w ON w.id = a.writer_id
          WHERE a.status = 'pending' AND ${NOT_OWN_A} ORDER BY a.id LIMIT 20`,
      ).bind(...ownBinds(me)).all<{ id: number; question_id: number; question: string; draft: string | null; transcript: string | null; consent_choice: string; show_name: number; duration_ms: number; name: string }>();
      return json({ items: results.map((r) => ({ id: r.id, questionId: r.question_id, question: r.question, draft: r.draft, transcript: r.transcript, choice: r.consent_choice, showName: !!r.show_name, name: r.name, durationMs: r.duration_ms })), waiting: results.length });
    }
    if (sub === "/audio") {
      const row = await env.DB.prepare("SELECT r2_key FROM elder_answers WHERE id = ?1").bind(Number(new URL(req.url).searchParams.get("id"))).first<{ r2_key: string }>();
      return row ? streamPart(req, env, row.r2_key, "private, no-store") : fail("not_found", 404);
    }
    return fail("not_found", 404);
  }
  if (req.method !== "POST" || !isId(b.id)) return fail(req.method === "POST" ? "bad_request" : "not_found", req.method === "POST" ? 400 : 404);
  const id = b.id;
  const blank = b.note === undefined || b.note === null || (typeof b.note === "string" && !b.note.trim());
  const text = blank ? null : cleanText(b.note, 300);
  if (!blank && !text) return fail("bad_request");
  const mineSql = "(lower(reviewed_by) = ?2 OR ?3 = 1)";

  if (sub.startsWith("/questions/")) {
    const q = await env.DB.prepare("SELECT * FROM elder_questions WHERE id = ?1").bind(id).first<Q>();
    if (!q) return fail("not_found", 404);
    if (sub === "/questions/decide") {
      const to = ({ open: "open", reject: "rejected", close: "closed" } as Record<string, string>)[b.decision as string];
      if (!to) return fail("bad_request");
      const from = to === "closed" ? "status = 'open'" : "status = 'pending'";
      if (to !== "closed" && !me.owner && (await env.DB.prepare(`SELECT 1 AS x FROM elder_questions q JOIN writers w ON w.id = q.writer_id WHERE q.id = ?5 AND ${ownQ("q")}`).bind(...ownBinds(me), id).first())) return OWN();
      const r = await env.DB.prepare(`UPDATE elder_questions SET status = ?2, reviewed_by = ?3, reviewed_at = ?4, review_note = ?5 WHERE id = ?1 AND ${from}`).bind(id, to, lower, now, text).run();
      return r.meta.changes ? json({ ok: true }) : fail("not_found", 404);
    }
    if (sub === "/questions/undo") {
      const r = await env.DB.prepare(`UPDATE elder_questions SET status = 'pending', reviewed_by = NULL, reviewed_at = NULL, review_note = NULL WHERE id = ?1 AND status IN ('open', 'rejected', 'closed') AND ${mineSql}`).bind(id, lower, me.owner).run();
      return r.meta.changes ? json({ ok: true }) : fail("nothing_to_undo", 404);
    }
    return fail("not_found", 404);
  }

  if (sub.startsWith("/answers/")) {
    const a = await env.DB.prepare("SELECT id, question_id, status, transcript, show_name, consent_choice FROM elder_answers WHERE id = ?1").bind(id).first<A>();
    if (!a) return fail("not_found", 404);
    const edit = (t: unknown) => { const v = typeof t === "string" && t.trim() ? cleanText(t, 2000) : null; return t === undefined ? undefined : v; };
    if (sub === "/answers/edit") {
      const t = edit(b.transcript);
      if (t === undefined || (b.transcript && !t)) return fail("bad_request");
      const r = await env.DB.prepare("UPDATE elder_answers SET transcript = ?2 WHERE id = ?1 AND status = 'pending'").bind(id, t).run();
      return r.meta.changes ? json({ ok: true }) : fail("not_found", 404);
    }
    if (sub === "/answers/decide") {
      const t = b.transcript === undefined ? a.transcript : edit(b.transcript);
      if (!["accept", "reject"].includes(b.decision as string) || (b.transcript !== undefined && b.transcript !== "" && !t)) return fail("bad_request");
      const accept = b.decision === "accept";
      if (accept && !t) return json({ error: "transcript_required", message: "Type the Paite you hear before accepting." }, 400);
      if (!me.owner && (await env.DB.prepare(`SELECT 1 AS x FROM elder_answers a JOIN writers w ON w.id = a.writer_id WHERE a.id = ?5 AND ${ownQ("a")}`).bind(...ownBinds(me), id).first())) return OWN();
      const r = await env.DB.prepare("UPDATE elder_answers SET status = ?2, reviewed_by = ?3, reviewed_at = ?4, review_note = ?5, transcript = ?6 WHERE id = ?1 AND status = 'pending'").bind(id, accept ? "accepted" : "rejected", lower, now, text, t).run();
      if (!r.meta.changes) return fail("not_found", 404);
      if (accept) await firstAnswer(env, a.question_id, now);
      return json({ ok: true });
    }
    if (sub === "/answers/undo") {
      const r = await env.DB.prepare(`UPDATE elder_answers SET status = 'pending', reviewed_by = NULL, reviewed_at = NULL, review_note = NULL WHERE id = ?1 AND status IN ('accepted', 'rejected') AND ${mineSql}`).bind(id, lower, me.owner).run();
      return r.meta.changes ? json({ ok: true }) : fail("nothing_to_undo", 404);
    }
  }
  return fail("not_found", 404);
}

/** The first accepted answer: stamp the question and, once ever, email the asker when they have a verified address. */
async function firstAnswer(env: Env, qid: number, now: number): Promise<void> {
  const first = await env.DB.prepare("UPDATE elder_questions SET first_answer_at = ?2 WHERE id = ?1 AND first_answer_at IS NULL").bind(qid, now).run();
  if (!first.meta.changes) return;
  const w = await env.DB.prepare("SELECT w.email FROM elder_questions q JOIN writers w ON w.id = q.writer_id WHERE q.id = ?1 AND w.email IS NOT NULL AND w.email_verified_at IS NOT NULL").bind(qid).first<{ email: string }>();
  if (w && (await mail(env, w.email, "An elder answered your question", `An elder answered your question on Paite Daily:\n${SITE}/elder#mine\n`))) {
    await env.DB.prepare("UPDATE elder_questions SET email_sent_at = ?2 WHERE id = ?1").bind(qid, now).run();
  }
}

// ---------------------------------------------------------------------------------------------------- dataset

/** elder/answers.jsonl: accepted answers whose elder chose 'open'. No audio bytes, no asker. Wiki-only answers never appear. */
export async function elderManifest(env: Env): Promise<string> {
  const { results } = await env.DB.prepare(
    `SELECT a.id, a.question_id, q.text AS question, a.transcript, a.duration_ms, a.reviewed_at, CASE WHEN a.show_name = 1 THEN w.name END AS name
       FROM elder_answers a JOIN elder_questions q ON q.id = a.question_id JOIN writers w ON w.id = a.writer_id
      WHERE a.status = 'accepted' AND a.consent_choice = 'open' AND q.status IN ('open', 'closed') ORDER BY a.id`,
  ).all<{ id: number; question_id: number; question: string; transcript: string | null; duration_ms: number; reviewed_at: number | null; name: string | null }>();
  const lines = results.map((r) => JSON.stringify({
    id: `elder:${r.id}`, url: `${SITE}/elder/${r.question_id}`, question: hideContacts(r.question), transcript: hideContacts(r.transcript ?? ""),
    audio: `${SITE}/audio/elder/${r.id}`, duration_ms: r.duration_ms, elder: r.name, date: new Date(r.reviewed_at ?? 0).toISOString().slice(0, 10), licence: "CC-BY-4.0",
  }));
  return lines.length ? lines.join("\n") + "\n" : "";
}

/** Nightly: write elder/answers.jsonl to the dataset repo when it changed. Null when nothing was ever shared that way. */
export async function exportElder(env: Env, fetcher: typeof fetch): Promise<{ answers: number } | null> {
  const ever = await env.DB.prepare("SELECT 1 AS x FROM elder_answers WHERE consent_choice = 'open' AND status IN ('accepted', 'withdrawn') LIMIT 1").first();
  if (!ever) return null;
  const content = await elderManifest(env);
  const b64 = toBase64Utf8(content);
  const url = `https://api.github.com/repos/${env.CORPUS_REPO}/contents/elder/answers.jsonl`;
  const head = { authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: "application/vnd.github+json", "user-agent": "paite-daily" };
  const cur = await fetcher(`${url}?ref=${encodeURIComponent(env.CORPUS_BRANCH)}`, { headers: head, signal: AbortSignal.timeout(15_000) });
  if (!cur.ok && cur.status !== 404) throw new Error(`GitHub GET elder/answers.jsonl ${cur.status}`);
  const old = cur.ok ? ((await cur.json()) as { sha?: string; content?: string }) : {};
  if ((old.content ?? "").replace(/\s/g, "") === b64 || (!cur.ok && !content)) return null;
  const res = await fetcher(url, { method: "PUT", headers: { ...head, "content-type": "application/json" }, body: JSON.stringify({ message: "elder: update answers.jsonl", content: b64, branch: env.CORPUS_BRANCH, sha: old.sha }), signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`GitHub PUT elder/answers.jsonl ${res.status}`);
  return { answers: content ? content.trim().split("\n").length : 0 };
}

// ---------------------------------------------------------------------------------------------------- pages

const page = (s: string) => new Response(s, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=300" } });

function shell(title: string, desc: string, path: string, h1: string, lead: string, main: string, dataset = ""): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)} · Paite Daily</title>
<meta name="theme-color" content="#f5f1e8">
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${SITE}${path}">
<meta property="og:site_name" content="Paite Daily">
<meta property="og:type" content="website">
<meta property="og:url" content="${SITE}${path}">
<meta property="og:title" content="${esc(title)} · Paite Daily">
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
</head>
<body class="cp blue">
${dtop("elder")}
<header class="hero"><div class="hero-nav"><a class="back" href="/elder"><span aria-hidden="true">&larr;</span> Ask an Elder</a></div><h1>${esc(h1)}</h1><p>${esc(lead)}</p></header>
<main class="gl">
<div class="dy-wrap elder"${dataset}>
${main}
</div>
${FOOTER}
</main>
${dataset ? '<script src="/elder.js"></script>\n' : ""}<script src="/back.js"></script>
<script src="/pwa.js"></script>
<script src="/track.js"></script>
</body></html>`;
}

export function renderElder(): string {
  return shell("Ask an Elder", "Ask a question about Paite words, life or customs. A Paite speaker answers with a voice note.", "/elder", "Ask an Elder",
    "Ask a question about Paite words, life or customs. A Paite speaker answers with a voice note.",
    `<section class="dy" id="ask" aria-labelledby="ask-h"><h2 class="dy-l" id="ask-h">Your question</h2>
<form id="ask-form" autocomplete="off"><label class="el-l" for="ask-q">In English or simple Paite</label><div class="el-row"><input id="ask-q" name="q" type="text" minlength="5" maxlength="300" required placeholder="How did people greet each other in the village?"><button type="submit" class="el-go">Ask</button></div></form>
<p class="el-note">Reviewers read every question first. Please don't share phone numbers or addresses.</p>
<p class="dy-st" id="ask-st" role="status" aria-live="polite"></p><div id="ask-card"></div></section>
<section class="dy" id="mine" hidden aria-labelledby="mine-h"><h2 class="dy-l" id="mine-h">Your questions</h2><div id="mine-list"></div></section>
<section class="dy" id="answered" aria-labelledby="answered-h"><h2 class="dy-l" id="answered-h">Answered questions</h2><div id="answered-list"></div><p class="el-note" id="answered-empty" hidden>No answers yet. Be the first to ask.</p><button type="button" class="el-btn" id="answered-more" hidden>More</button></section>
<p class="el-help"><a href="/elder/answer">Can you answer? Help as an elder</a></p>
<p class="el-help"><a href="/interview">Have an elder at home? Interview your grandparent</a></p>
<noscript><p class="el-note">This page needs JavaScript.</p></noscript>`,
    ' data-page="ask"');
}

export function renderElderAnswer(): string {
  return shell("Help as an elder", "Answer a question about Paite with a short voice note.", "/elder/answer", "Help as an elder",
    "Speak as you would to a grandchild. One or two minutes is plenty.",
    `<p class="el-note">Reviewers listen to every answer before anyone else can. Your answer is shared only as you choose below.</p>
<p class="dy-st" id="ans-st" role="status" aria-live="polite"></p><div id="ans-card"></div>
<div id="ans-list"></div>
<p class="el-note" id="ans-empty" hidden>No questions are waiting. Thank you for checking.</p>
<noscript><p class="el-note">This page needs JavaScript.</p></noscript>`,
    ` data-page="answer" data-open="${esc(TERMS.elderOpen)}" data-wiki="${esc(TERMS.elderWiki)}"`);
}

/** /elder/<id>: an answered question, for sharing. Null (404) unless it is open or closed with an accepted answer. */
async function renderQuestion(env: Env, id: number): Promise<string | null> {
  const q = await env.DB.prepare("SELECT id, text FROM elder_questions WHERE id = ?1 AND status IN ('open', 'closed')").bind(id).first<{ id: number; text: string }>();
  const answers = q ? (await acceptedFor(env, [id])).get(id) : undefined;
  if (!q || !answers?.length) return null;
  const text = hideContacts(q.text);
  const list = answers.map((a) => `<section class="el-ans"><audio controls preload="none" src="${a.audio}"></audio>${a.transcript ? `<p class="el-t" lang="pck">${esc(a.transcript)}</p>` : ""}<p class="el-by">Answered by ${a.name ? esc(a.name) : "a Paite speaker"}</p></section>`).join("");
  return shell(text, `A Paite speaker answers: ${text}`, `/elder/${id}`, text, "A question answered by a Paite speaker", list + '<p class="el-help"><a href="/elder">Ask your own question</a></p>');
}
