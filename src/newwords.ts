import { reviewerName } from "./access";
import { recordConsent, TERMS } from "./consent";
import { esc } from "./contributors";
import { requireContributor } from "./contributor";
import { dtop } from "./dtop";
import { FOOTER } from "./footer";
import { ownBinds, ownSql, type Me } from "./own";
import { hideContacts } from "./privacy";
import { cap, cleanText, isId } from "./text";
import { json, type Deps, type Env } from "./types";
import { limited, note } from "./writings";

// Paite words for new things (plans/051-new-words.md). People suggest things and propose Paite words, others vote,
// a reviewer recommends one and it joins the dictionary (glossary). Nothing here uses AI and nothing writes Paite.

const SITE = "https://paite.lamkalabs.com";
const DAY = 24 * 3_600_000;
const NOTE = "New word for a modern thing, chosen by the community.";
const fail = (error: string, status = 400, message?: string) => json(message ? { error, message } : { error }, status);
const SIGN_IN = () => json({ error: "sign_in", message: "Please sign in." }, 401);
const body = async (req: Request): Promise<Record<string, unknown>> => { try { const b = await req.json(); return b && typeof b === "object" ? (b as Record<string, unknown>) : {}; } catch { return {}; } };
const opt = (v: unknown, max: number): string | null | undefined => (v === undefined || v === null || (typeof v === "string" && !v.trim()) ? null : cleanText(v, max) ?? undefined);

// ---------------------------------------------------------------------------------------------------- public and learner routes

export async function handleNewWords(req: Request, env: Env, deps: Deps): Promise<Response | null> {
  const url = new URL(req.url), { pathname } = url, now = deps.now();
  const get = req.method === "GET";
  if (pathname === "/new-words" && get) return new Response(renderNewWords(), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=300" } });
  if (!pathname.startsWith("/api/new-words")) return null;
  if (!get && req.headers.get("Origin") !== null && req.headers.get("Origin") !== url.origin) return fail("cross_site", 403);

  if (pathname === "/api/new-words" && get) {
    const who = await requireContributor(req, env, now);
    const me = who?.writerId ?? 0;
    const [things, props, votes] = await env.DB.batch([
      env.DB.prepare("SELECT id, english, note FROM nw_things WHERE status = 'open'"),
      env.DB.prepare(`SELECT p.id, p.thing_id AS thingId, p.paite, p.why, p.status, p.writer_id AS wid, CASE WHEN p.show_name = 1 THEN w.name END AS name,
          (SELECT count(*) FROM nw_votes v WHERE v.proposal_id = p.id) AS votes
        FROM nw_proposals p JOIN nw_things t ON t.id = p.thing_id AND t.status = 'open' JOIN writers w ON w.id = p.writer_id WHERE p.status IN ('open', 'recommended')`),
      env.DB.prepare("SELECT proposal_id AS pid FROM nw_votes WHERE writer_id = ?1").bind(me),
    ]);
    const mine = new Set((votes.results as { pid: number }[]).map((v) => v.pid));
    const rows = (props.results as { id: number; thingId: number; paite: string; why: string | null; status: string; wid: number; name: string | null; votes: number }[]);
    const out = (things.results as { id: number; english: string; note: string | null }[]).map((t) => {
      const ps = rows.filter((p) => p.thingId === t.id).map((p) => ({ id: p.id, paite: p.paite, why: p.why && hideContacts(p.why), name: p.name, votes: p.votes, recommended: p.status === "recommended", mine: p.wid === me, myVote: mine.has(p.id) }))
        .sort((a, b) => Number(b.recommended) - Number(a.recommended) || b.votes - a.votes || a.id - b.id);
      return { id: t.id, english: t.english, note: t.note, recommended: ps.some((p) => p.recommended), total: ps.reduce((n, p) => n + p.votes, 0), proposals: ps };
    }).sort((a, b) => Number(a.recommended) - Number(b.recommended) || b.total - a.total || a.id - b.id);
    return json({ signedIn: !!who, things: out }, 200, "no-store");
  }

  const who = await requireContributor(req, env, now);
  if (!who) return SIGN_IN();

  if (pathname === "/api/new-words/mine" && get) {
    const [things, props] = await env.DB.batch([
      env.DB.prepare("SELECT id, english, status, review_note AS reviewNote FROM nw_things WHERE writer_id = ?1 ORDER BY id DESC LIMIT 50").bind(who.writerId),
      env.DB.prepare(`SELECT p.id, t.english, p.paite, p.status, p.review_note AS reviewNote FROM nw_proposals p JOIN nw_things t ON t.id = p.thing_id
        WHERE p.writer_id = ?1 AND p.status <> 'withdrawn' ORDER BY p.id DESC LIMIT 100`).bind(who.writerId),
    ]);
    return json({ things: things.results, proposals: props.results }, 200, "no-store");
  }

  const b = await body(req);
  if (pathname === "/api/new-words/vote" && (req.method === "POST" || req.method === "DELETE")) {
    if (!isId(b.proposalId)) return fail("bad_request");
    if (req.method === "DELETE") { await env.DB.prepare("DELETE FROM nw_votes WHERE proposal_id = ?1 AND writer_id = ?2").bind(b.proposalId, who.writerId).run(); return json({ ok: true }); }
    const r = await env.DB.prepare(`INSERT INTO nw_votes (thing_id, proposal_id, writer_id, at)
      SELECT p.thing_id, p.id, ?2, ?3 FROM nw_proposals p JOIN nw_things t ON t.id = p.thing_id AND t.status = 'open'
      WHERE p.id = ?1 AND p.status IN ('open', 'recommended') AND p.writer_id <> ?2
      ON CONFLICT (thing_id, writer_id) DO UPDATE SET proposal_id = excluded.proposal_id, at = excluded.at`).bind(b.proposalId, who.writerId, now).run();
    if (r.meta.changes) return json({ ok: true });
    const own = await env.DB.prepare("SELECT 1 AS x FROM nw_proposals WHERE id = ?1 AND writer_id = ?2").bind(b.proposalId, who.writerId).first();
    return own ? fail("own_proposal", 409, "You cannot vote for your own word.") : fail("not_found", 404);
  }
  if (req.method !== "POST") return fail("not_found", 404);

  if (pathname === "/api/new-words/thing") {
    const english = cleanText(b.english, 60), hint = opt(b.note, 120);
    if (!english || english.length < 2 || hint === undefined) return fail("bad_request");
    if (await env.DB.prepare("SELECT 1 AS x FROM nw_things WHERE lower(english) = lower(?1)").bind(english).first()) return fail("exists", 409, "That thing is already on the list or waiting for review.");
    if (await limited(env, `nwt:${who.writerId}`, 3, DAY, now)) return fail("slow_down", 429, "You have suggested three things today. Please try again tomorrow.");
    await note(env, [`nwt:${who.writerId}`], now);
    await env.DB.prepare("INSERT INTO nw_things (english, note, writer_id, created_at) VALUES (?1, ?2, ?3, ?4)").bind(english, hint, who.writerId, now).run();
    return json({ ok: true });
  }

  if (pathname === "/api/new-words/propose") {
    const paite = cleanText(b.paite, 60), why = opt(b.why, 300);
    if (!isId(b.thingId) || !paite || why === undefined) return fail("bad_request");
    if (!(await env.DB.prepare("SELECT 1 AS x FROM nw_things WHERE id = ?1 AND status = 'open'").bind(b.thingId).first())) return fail("not_found", 404);
    const dup = await env.DB.prepare("SELECT id, status FROM nw_proposals WHERE thing_id = ?1 AND lower(paite) = lower(?2) AND status IN ('pending', 'open', 'recommended')").bind(b.thingId, paite).first<{ id: number; status: string }>();
    if (dup) return json({ error: "already_proposed", id: dup.status === "pending" ? null : dup.id, message: dup.status === "pending" ? "Someone already proposed this word. It is waiting for review." : "Someone already proposed this. Vote for it instead." }, 409);
    if (await env.DB.prepare("SELECT 1 AS x FROM nw_proposals WHERE thing_id = ?1 AND writer_id = ?2 AND status IN ('pending', 'open', 'recommended')").bind(b.thingId, who.writerId).first())
      return fail("already_yours", 409, "You already proposed a word for this. Withdraw it first to propose another.");
    if (await limited(env, `nwp:${who.writerId}`, 5, DAY, now)) return fail("slow_down", 429, "You have proposed five words today. Please try again tomorrow.");
    await note(env, [`nwp:${who.writerId}`], now);
    const r = await env.DB.batch([
      env.DB.prepare("INSERT INTO nw_proposals (thing_id, writer_id, paite, why, show_name, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)").bind(b.thingId, who.writerId, paite, why, b.showName === true ? 1 : 0, now),
      recordConsent(env, { kind: "new_word", who: "writer:" + who.writerId, whoName: b.showName === true ? who.name : null, licence: "CC-BY-4.0", terms: TERMS.notice, method: "notice", at: now }),
    ]);
    return json({ ok: true, id: r[0].meta.last_row_id });
  }

  const w = /^\/api\/new-words\/(\d{1,10})\/withdraw$/.exec(pathname);
  if (w) {
    const r = await env.DB.batch([
      env.DB.prepare("UPDATE nw_proposals SET status = 'withdrawn' WHERE id = ?1 AND writer_id = ?2 AND status IN ('pending', 'open')").bind(Number(w[1]), who.writerId),
      env.DB.prepare("DELETE FROM nw_votes WHERE proposal_id = ?1 AND NOT EXISTS (SELECT 1 FROM nw_proposals WHERE id = ?1 AND status IN ('open', 'recommended'))").bind(Number(w[1])),
    ]);
    return r[0].meta.changes ? json({ ok: true }) : fail("not_found", 404);
  }
  return fail("not_found", 404);
}

// ---------------------------------------------------------------------------------------------------- review

const OWN = () => json({ error: "own_submission", message: "This is your own submission. Another reviewer will check it." }, 409);
const OWN_T = ownSql("t.writer_id", "w.name", "datetime(t.created_at / 1000, 'unixepoch')", { e: 1, n: 2, o: 3, t: 4 });
const OWN_P = ownSql("p.writer_id", "w.name", "datetime(p.created_at / 1000, 'unixepoch')", { e: 1, n: 2, o: 3, t: 4 });
const T_FROM = "nw_things t LEFT JOIN writers w ON w.id = t.writer_id";
const P_FROM = "nw_proposals p JOIN nw_things t ON t.id = p.thing_id JOIN writers w ON w.id = p.writer_id";

/** /review/api/new-words... Null when the path is not a new-words path. Every route is for a signed-in reviewer (review.ts checked). */
export async function handleNewWordsReview(req: Request, pathname: string, b: Record<string, unknown>, env: Env, email: string, me: Me): Promise<Response | null> {
  if (!pathname.startsWith("/review/api/new-words/")) return null;
  const sub = pathname.slice("/review/api/new-words".length), lower = email.toLowerCase(), now = me.now, binds = ownBinds(me);

  if (req.method === "GET") {
    if (sub === "/waiting") {
      const r = await env.DB.prepare(`SELECT (SELECT count(*) FROM ${T_FROM} WHERE t.status = 'pending' AND NOT ${OWN_T})
        + (SELECT count(*) FROM ${P_FROM} WHERE p.status = 'pending' AND t.status = 'open' AND NOT ${OWN_P}) AS n`).bind(...binds).first<{ n: number }>();
      return json({ n: r!.n });
    }
    if (sub === "/queue") {
      const [things, props, cands] = await env.DB.batch([
        env.DB.prepare(`SELECT t.id, t.english, t.note FROM ${T_FROM} WHERE t.status = 'pending' AND NOT ${OWN_T} ORDER BY t.id LIMIT 30`).bind(...binds),
        env.DB.prepare(`SELECT p.id, t.english, p.paite, p.why FROM ${P_FROM} WHERE p.status = 'pending' AND t.status = 'open' AND NOT ${OWN_P} ORDER BY p.id LIMIT 30`).bind(...binds),
        env.DB.prepare(`SELECT p.id, p.thing_id AS thingId, t.english, p.paite, p.why, p.status, (SELECT count(*) FROM nw_votes v WHERE v.proposal_id = p.id) AS votes
          FROM ${P_FROM} WHERE p.status IN ('open', 'recommended') AND t.status = 'open' AND NOT ${OWN_P} ORDER BY p.thing_id, p.id LIMIT 300`).bind(...binds),
      ]);
      return json({ things: things.results, proposals: props.results, candidates: cands.results, waiting: things.results.length + props.results.length });
    }
    return fail("not_found", 404);
  }
  if (req.method !== "POST" || !isId(b.id)) return fail(req.method === "POST" ? "bad_request" : "not_found", req.method === "POST" ? 400 : 404);
  const id = b.id;
  const text = (): string | null | undefined => opt(b.note, 500);

  if (sub === "/thing/decide") {
    const action = b.action as string, why = text();
    if (!["open", "reject", "close"].includes(action) || why === undefined) return fail("bad_request");
    if (action === "reject" && (!why || why.length < 5)) return fail("note_required", 400, "Please add a short note (at least 5 letters).");
    if (!me.owner && (await env.DB.prepare(`SELECT 1 AS x FROM ${T_FROM} WHERE t.id = ?5 AND ${OWN_T}`).bind(...binds, id).first())) return OWN();
    const status = action === "open" ? "open" : action === "reject" ? "rejected" : "closed";
    const r = await env.DB.prepare("UPDATE nw_things SET status = ?2, review_note = ?3, reviewed_by = ?4, reviewed_at = ?5 WHERE id = ?1 AND status = ?6").bind(id, status, why, lower, now, action === "close" ? "open" : "pending").run();
    return r.meta.changes ? json({ ok: true }) : fail("not_found", 404);
  }

  if (sub === "/proposal/decide") {
    const action = b.action as string, why = text();
    if (!["open", "reject"].includes(action) || why === undefined) return fail("bad_request");
    if (action === "reject" && (!why || why.length < 5)) return fail("note_required", 400, "Please add a short note (at least 5 letters).");
    if (!me.owner && (await env.DB.prepare(`SELECT 1 AS x FROM ${P_FROM} WHERE p.id = ?5 AND ${OWN_P}`).bind(...binds, id).first())) return OWN();
    const r = await env.DB.batch([
      env.DB.prepare(`UPDATE nw_proposals SET status = ?2, review_note = ?3, reviewed_by = ?4, reviewed_at = ?5 WHERE id = ?1 AND status IN (${action === "open" ? "'pending'" : "'pending', 'open'"})`).bind(id, action === "open" ? "open" : "rejected", why, lower, now),
      env.DB.prepare("DELETE FROM nw_votes WHERE proposal_id = ?1 AND NOT EXISTS (SELECT 1 FROM nw_proposals WHERE id = ?1 AND status IN ('open', 'recommended'))").bind(id),
    ]);
    return r[0].meta.changes ? json({ ok: true }) : fail("not_found", 404);
  }

  if (sub === "/recommend") {
    const p = await env.DB.prepare(`SELECT p.id, p.thing_id, p.paite, p.show_name, p.status, t.english, t.status AS ts, w.name FROM ${P_FROM} WHERE p.id = ?1`)
      .bind(id).first<{ id: number; thing_id: number; paite: string; show_name: number; status: string; english: string; ts: string; name: string }>();
    if (!p || p.status !== "open" || p.ts !== "open") return fail("not_found", 404);
    if (!me.owner && (await env.DB.prepare(`SELECT 1 AS x FROM ${P_FROM} WHERE p.id = ?5 AND ${OWN_P}`).bind(...binds, id).first())) return OWN();
    const prev = await env.DB.prepare("SELECT id, glossary_id FROM nw_proposals WHERE thing_id = ?1 AND status = 'recommended'").bind(p.thing_id).first<{ id: number; glossary_id: number | null }>();
    const by = await reviewerName(env, email), shown = p.show_name === 1;
    const stmts = [];
    if (prev) stmts.push(env.DB.prepare("DELETE FROM glossary WHERE id = ?1").bind(prev.glossary_id ?? 0), env.DB.prepare("UPDATE nw_proposals SET status = 'open', glossary_id = NULL WHERE id = ?1").bind(prev.id));
    stmts.push(
      env.DB.prepare("UPDATE nw_proposals SET status = 'recommended', reviewed_by = ?2, reviewed_at = ?3 WHERE id = ?1 AND status = 'open'").bind(id, lower, now),
      env.DB.prepare("INSERT OR IGNORE INTO glossary (paite, english, note, source, contributor_name, reviewed_by) SELECT ?1, ?2, ?3, 'contributed', ?4, ?5 WHERE changes() > 0")
        .bind(cap(p.paite), cap(p.english), shown ? `${NOTE} Proposed by ${p.name}.` : NOTE, shown ? p.name : null, by),
      env.DB.prepare("UPDATE nw_proposals SET glossary_id = last_insert_rowid() WHERE id = ?1 AND status = 'recommended' AND changes() > 0").bind(id),
    );
    await env.DB.batch(stmts);
    return json({ ok: true });
  }

  if (sub === "/proposal/undo") {
    const p = await env.DB.prepare("SELECT status, reviewed_by, glossary_id FROM nw_proposals WHERE id = ?1").bind(id).first<{ status: string; reviewed_by: string | null; glossary_id: number | null }>();
    if (!p || !["open", "rejected", "recommended"].includes(p.status) || (!me.owner && (p.reviewed_by ?? "").toLowerCase() !== lower)) return fail("nothing_to_undo", 404);
    if (p.status === "recommended") {
      await env.DB.batch([env.DB.prepare("DELETE FROM glossary WHERE id = ?1").bind(p.glossary_id ?? 0), env.DB.prepare("UPDATE nw_proposals SET status = 'open', glossary_id = NULL WHERE id = ?1").bind(id)]);
    } else {
      await env.DB.batch([env.DB.prepare("UPDATE nw_proposals SET status = 'pending', review_note = NULL, reviewed_by = NULL, reviewed_at = NULL WHERE id = ?1").bind(id), env.DB.prepare("DELETE FROM nw_votes WHERE proposal_id = ?1").bind(id)]);
    }
    return json({ ok: true });
  }

  if (sub === "/thing/undo") {
    const t = await env.DB.prepare("SELECT status, reviewed_by FROM nw_things WHERE id = ?1").bind(id).first<{ status: string; reviewed_by: string | null }>();
    if (!t || t.status === "pending" || (!me.owner && (t.reviewed_by ?? "").toLowerCase() !== lower)) return fail("nothing_to_undo", 404);
    if (await env.DB.prepare("SELECT 1 AS x FROM nw_proposals WHERE thing_id = ?1 AND status = 'recommended'").bind(id).first()) return fail("recommended", 409, "A word is recommended for this. Undo that first.");
    await env.DB.prepare("UPDATE nw_things SET status = 'pending', review_note = NULL, reviewed_by = NULL, reviewed_at = NULL WHERE id = ?1").bind(id).run();
    return json({ ok: true });
  }
  return fail("not_found", 404);
}

// ---------------------------------------------------------------------------------------------------- page

export function renderNewWords(): string {
  const desc = "What should we call a phone charger or a selfie in Paite? Propose a word, vote for the best one. Reviewers add the favourite to the dictionary.";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Paite words for new things · Paite Daily</title>
<meta name="theme-color" content="#f5f1e8">
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${SITE}/new-words">
<meta property="og:site_name" content="Paite Daily">
<meta property="og:type" content="website">
<meta property="og:url" content="${SITE}/new-words">
<meta property="og:title" content="Paite words for new things · Paite Daily">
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
<link rel="stylesheet" href="/new-words.css">
</head>
<body class="cp blue">
${dtop("newwords")}
<header class="hero"><div class="hero-nav"><a class="back" href="/" data-back><span aria-hidden="true">&larr;</span> Back</a></div><h1>Paite words for new things</h1><p>What should we call a phone charger or a selfie in Paite? Propose a word, vote for the best one. Reviewers add the favourite to the dictionary.</p></header>
<main class="gl">
<div class="dy-wrap elder">
<section class="dy" aria-labelledby="things-h"><h2 class="dy-l" id="things-h">Things</h2>
<label class="el-l" for="nw-q">Find a thing</label><input id="nw-q" type="search" autocomplete="off" maxlength="60">
<p class="dy-st" id="nw-st" role="status" aria-live="polite"></p><div id="nw-list"></div></section>
<section class="dy" id="suggest" aria-labelledby="suggest-h"><h2 class="dy-l" id="suggest-h">Suggest a new thing</h2>
<form id="nw-thing" class="el-form" autocomplete="off"><label class="el-l" for="nw-en">Its name in English</label><input id="nw-en" type="text" minlength="2" maxlength="60" required>
<label class="el-l" for="nw-hint">A short hint (optional)</label><input id="nw-hint" type="text" maxlength="120">
<button type="submit" class="el-go">Send</button></form><div id="nw-card"></div></section>
<section class="dy" id="mine" hidden aria-labelledby="mine-h"><h2 class="dy-l" id="mine-h">Yours</h2><div id="mine-list"></div></section>
<p class="el-note">${esc(TERMS.notice)} A reviewer checks every word and thing before others see it.</p>
<p class="el-help"><a href="/dictionary">Recommended words are in the dictionary</a> · <a href="/learn">Learn a little Paite every day</a></p>
<noscript><p class="el-note">This page needs JavaScript.</p></noscript>
</div>
${FOOTER}
</main>
<script src="/new-words.js"></script>
<script src="/back.js"></script>
<script src="/pwa.js"></script>
<script src="/track.js"></script>
</body></html>`;
}
