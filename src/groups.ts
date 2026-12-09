import { hashIp } from "./apply";
import { dtop } from "./dtop";
import { board, KINDS, refreshCounts, refreshIfStale } from "./groupboards";
import { FOOTER } from "./footer";
import { accountSession } from "./login";
import { cleanText } from "./text";
import { json, type Env } from "./types";
import { limited, note } from "./writings";

// Learning groups (plan 044 part B). Joined with a code; a shared monthly goal; no ranking, no messages.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const MAX_OPEN = 3, JOIN_MAX = 10, HOUR = 3_600_000;

export function newCode(): string {
  let c = "";
  while (c.length < 8) for (const b of crypto.getRandomValues(new Uint8Array(16))) if (b < 248 && c.length < 8) c += ALPHABET[b % 31];
  return c;
}
/** Ignores case, spaces and dashes. Returns null when what is left cannot be a code. */
export const normaliseCode = (s: unknown): string | null => {
  const c = typeof s === "string" ? s.toUpperCase().replace(/[\s-]/g, "") : "";
  return /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/.test(c) ? c : null;
};
const show = (c: string) => `${c.slice(0, 4)}-${c.slice(4)}`;

/** First and next month starts (UTC) as YYYY-MM-DD and as ms. */
function month(now: number) {
  const d = new Date(now), y = d.getUTCFullYear(), m = d.getUTCMonth();
  const s = new Date(Date.UTC(y, m, 1)), e = new Date(Date.UTC(y, m + 1, 1));
  return { s: s.toISOString().slice(0, 10), e: e.toISOString().slice(0, 10), sMs: s.getTime(), eMs: e.getTime() };
}

type G = { id: number; name: string; code: string; leader_id: number; monthly_goal: number; closed_at: number | null; leader: string; public: number; blurb: string | null; kind: string };

const openCount = async (env: Env, writerId: number) => (await env.DB.prepare(
  "SELECT COUNT(*) AS n FROM group_members m JOIN groups g ON g.id = m.group_id WHERE m.writer_id = ?1 AND m.left_at IS NULL AND g.closed_at IS NULL").bind(writerId).first<{ n: number }>())!.n;

/** The group as this member sees it. Counts use current members and this month only. */
async function view(env: Env, g: G, me: number, now: number) {
  const t = month(now);
  const members = (await env.DB.prepare("SELECT w.id, w.name FROM group_members m JOIN writers w ON w.id = m.writer_id WHERE m.group_id = ?1 AND m.left_at IS NULL ORDER BY m.joined_at, w.id").bind(g.id).all<{ id: number; name: string }>()).results;
  const lessons = (await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM learn_days d JOIN group_members m ON m.writer_id = d.writer_id AND m.group_id = ?1 AND m.left_at IS NULL WHERE d.day >= ?2 AND d.day < ?3").bind(g.id, t.s, t.e).first<{ n: number }>())!.n;
  // Same definition as the contributor badge (a checked answer, saying, recording or song line), counted by the month it was checked.
  const who = "IN (SELECT writer_id FROM group_members WHERE group_id = ?1 AND left_at IS NULL)";
  const contributions = (await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM answers WHERE writer_id ${who} AND status IN ('accepted', 'also_correct') AND substr(created_at, 1, 10) >= ?2 AND substr(created_at, 1, 10) < ?3)
          + (SELECT COUNT(*) FROM proverb_answers WHERE writer_id ${who} AND status IN ('accepted', 'also_correct') AND substr(created_at, 1, 10) >= ?2 AND substr(created_at, 1, 10) < ?3)
          + (SELECT COUNT(*) FROM recordings WHERE writer_id ${who} AND status = 'accepted' AND substr(reviewed_at, 1, 10) >= ?2 AND substr(reviewed_at, 1, 10) < ?3)
          + (SELECT COUNT(*) FROM word_recordings WHERE writer_id ${who} AND status = 'accepted' AND substr(reviewed_at, 1, 10) >= ?2 AND substr(reviewed_at, 1, 10) < ?3)
          + (SELECT COUNT(*) FROM song_lines WHERE translator_id ${who} AND status = 'approved' AND reviewed_at >= ?4 AND reviewed_at < ?5) AS n`)
    .bind(g.id, t.s, t.e, t.sMs, t.eMs).first<{ n: number }>())!.n;
  const leads = g.leader_id === me;
  return { id: g.id, name: g.name, leader: g.leader, isLeader: leads, goal: g.monthly_goal, lessons, contributions, memberCount: members.length, closed: g.closed_at !== null, code: show(g.code), board: await board(env, g.id, now), ...(leads ? { wall: { public: g.public === 1, line: g.blurb ?? "", kind: g.kind }, members: members.map((m) => ({ id: m.id, name: m.name, leader: m.id === g.leader_id })) } : {}) };
}

const GROUP = "SELECT g.id, g.name, g.code, g.leader_id, g.monthly_goal, g.closed_at, g.public, g.blurb, g.kind, w.name AS leader FROM groups g JOIN writers w ON w.id = g.leader_id";
/** A group the person belongs to now. A group closed before this month is gone from view. */
async function mine(env: Env, id: number, me: number, now: number): Promise<G | null> {
  return env.DB.prepare(`${GROUP} JOIN group_members m ON m.group_id = g.id AND m.writer_id = ?2 AND m.left_at IS NULL WHERE g.id = ?1 AND (g.closed_at IS NULL OR g.closed_at >= ?3)`).bind(id, me, month(now).sMs).first<G>();
}

const cleanGoal = (v: unknown) => (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 100_000 ? (v as number) : null);

export async function handleGroups(req: Request, env: Env, now: number): Promise<Response> {
  const url = new URL(req.url);
  const parts = url.pathname.split("/").slice(3); // after /api/groups
  const post = req.method === "POST";
  if (!post && req.method !== "GET") return json({ error: "not_found" }, 404);
  const from = req.headers.get("Origin");
  if (post && from !== null && from !== url.origin) return json({ error: "cross_site" }, 403);
  const me = await accountSession(req, env, now);
  if (!me) return json({ error: "sign_in", message: "Please sign in." }, 401);
  let b: Record<string, unknown> = {};
  if (post) try { const j = await req.json(); if (j && typeof j === "object" && !Array.isArray(j)) b = j as Record<string, unknown>; } catch {}
  const bad = (message: string, status = 400) => json({ error: "bad_request", message }, status);

  if (parts.length === 0) {
    if (!post) {
      const { results } = await env.DB.prepare(`${GROUP} JOIN group_members m ON m.group_id = g.id AND m.writer_id = ?1 AND m.left_at IS NULL WHERE g.closed_at IS NULL OR g.closed_at >= ?2 ORDER BY g.closed_at IS NOT NULL, m.joined_at, g.id`).bind(me.writerId, month(now).sMs).all<G>();
      return json({ groups: await Promise.all(results.map((g) => view(env, g, me.writerId, now))) });
    }
    const name = cleanText(b.name, 60), goal = b.goal === undefined ? 100 : cleanGoal(b.goal);
    if (!name || name.length < 2) return bad("Please give the group a name of 2 to 60 letters.");
    if (goal === null) return bad("The goal is a whole number from 1 to 100000.");
    if ((await openCount(env, me.writerId)) >= MAX_OPEN) return bad("You are in 3 groups already. Leave one to start a new one.", 409);
    for (let i = 0; i < 5; i++) {
      try {
        // One batch, so a group never exists without its leader as a member.
        const code = newCode();
        const [r] = await env.DB.batch<{ id: number }>([
          env.DB.prepare("INSERT INTO groups (name, code, leader_id, monthly_goal, created_at) VALUES (?1, ?2, ?3, ?4, ?5) RETURNING id").bind(name, code, me.writerId, goal, now),
          env.DB.prepare("INSERT INTO group_members (group_id, writer_id, joined_at) SELECT id, ?2, ?3 FROM groups WHERE code = ?1").bind(code, me.writerId, now),
        ]);
        return json({ id: r!.results[0]!.id }, 201);
      } catch (e) { if (!/UNIQUE/i.test(String(e))) throw e; }
    }
    return json({ error: "try_again" }, 503);
  }

  if (parts[0] === "join") {
    if (!post || parts.length !== 1) return json({ error: "not_found" }, 404);
    const ip = await hashIp(req.headers.get("CF-Connecting-IP") ?? "unknown", env.SESSION_SECRET);
    const keys = [`gjoin:${me.writerId}`, `gjoin-ip:${ip}`];
    for (const k of keys) if (await limited(env, k, JOIN_MAX, HOUR, now)) return json({ error: "slow_down", message: "Too many tries. Please wait a while and try again." }, 429);
    await note(env, keys, now);
    const code = normaliseCode(b.code);
    const g = code ? await env.DB.prepare(`${GROUP} WHERE g.code = ?1 AND g.closed_at IS NULL`).bind(code).first<G>() : null;
    if (!g) return bad("No group has that code.", 404);
    const had = await env.DB.prepare("SELECT left_at FROM group_members WHERE group_id = ?1 AND writer_id = ?2").bind(g.id, me.writerId).first<{ left_at: number | null }>();
    if (had && had.left_at === null) return json({ id: g.id });
    if ((await openCount(env, me.writerId)) >= MAX_OPEN) return bad("You are in 3 groups already. Leave one to join this one.", 409);
    await env.DB.prepare("INSERT INTO group_members (group_id, writer_id, joined_at) VALUES (?1, ?2, ?3) ON CONFLICT (group_id, writer_id) DO UPDATE SET left_at = NULL, joined_at = excluded.joined_at").bind(g.id, me.writerId, now).run();
    return json({ id: g.id });
  }

  // Everything below is one group. Not a member: 404, whatever the action.
  if (!/^\d{1,9}$/.test(parts[0]) || parts.length > 2) return json({ error: "not_found" }, 404);
  const g = await mine(env, Number(parts[0]), me.writerId, now);
  if (!g) return json({ error: "not_found" }, 404);
  const act = parts[1];
  if (!post) { if (act) return json({ error: "not_found" }, 404); await refreshIfStale(env, g.id, now); return json(await view(env, g, me.writerId, now)); }
  if (act === "leave") {
    if (g.leader_id === me.writerId) return bad("The leader cannot leave. You can close the group instead.", 403);
    await env.DB.prepare("UPDATE group_members SET left_at = ?3 WHERE group_id = ?1 AND writer_id = ?2").bind(g.id, me.writerId, now).run();
    return json({ ok: true });
  }
  if (act !== undefined && !["code", "remove", "close", "wall"].includes(act)) return json({ error: "not_found" }, 404);
  if (g.leader_id !== me.writerId) return json({ error: "forbidden", message: "Only the leader can do that." }, 403);
  if (g.closed_at !== null) return bad("This group is closed.", 409);
  if (act === "code") {
    for (let i = 0; i < 5; i++) {
      const code = newCode();
      try { await env.DB.prepare("UPDATE groups SET code = ?2 WHERE id = ?1").bind(g.id, code).run(); return json({ code: show(code) }); } catch (e) { if (!/UNIQUE/i.test(String(e))) throw e; }
    }
    return json({ error: "try_again" }, 503);
  }
  if (act === "wall") {
    const line = b.line === undefined || b.line === "" ? null : cleanText(b.line, 80);
    if (typeof b.public !== "boolean" || (b.line !== undefined && b.line !== "" && !line)) return bad("Choose on or off, and keep the line to 80 letters.");
    if (b.kind !== undefined && !KINDS.includes(b.kind as string)) return bad("Choose what kind of group this is.");
    await env.DB.prepare("UPDATE groups SET public = ?2, blurb = ?3, kind = ?4 WHERE id = ?1").bind(g.id, b.public ? 1 : 0, line, (b.kind as string | undefined) ?? g.kind).run();
    if (b.public) await refreshCounts(env, g.id, now);
    return json({ ok: true });
  }
  if (act === "close") { await env.DB.prepare("UPDATE groups SET closed_at = ?2 WHERE id = ?1").bind(g.id, now).run(); return json({ ok: true }); }
  if (act === "remove") {
    const id = b.writerId;
    if (!Number.isInteger(id) || id === g.leader_id) return bad("Choose a member to remove.");
    const r = await env.DB.prepare("UPDATE group_members SET left_at = ?3 WHERE group_id = ?1 AND writer_id = ?2 AND left_at IS NULL").bind(g.id, id, now).run();
    return r.meta.changes ? json({ ok: true }) : json({ error: "not_found" }, 404);
  }
  // rename / goal
  const name = b.name === undefined ? g.name : cleanText(b.name, 60), goal = b.goal === undefined ? g.monthly_goal : cleanGoal(b.goal);
  if (!name || name.length < 2) return bad("Please give the group a name of 2 to 60 letters.");
  if (goal === null) return bad("The goal is a whole number from 1 to 100000.");
  await env.DB.prepare("UPDATE groups SET name = ?2, monthly_goal = ?3 WHERE id = ?1").bind(g.id, name, goal).run();
  return json(await view(env, { ...g, name, monthly_goal: goal }, me.writerId, now));
}

export function renderGroups(): string {
  const desc = "Learn Paite with friends and family and reach a goal together.";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Groups · Paite Daily</title>
<meta name="theme-color" content="#f5f1e8">
<meta name="description" content="${desc}">
<meta name="robots" content="noindex">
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
</head>
<body class="cp blue">
${dtop("learn")}
<header class="hero"><div class="hero-nav"><a class="back" href="/learn"><span aria-hidden="true">&larr;</span> Learn</a></div><h1>Groups</h1><p>Learn with friends or family. Share a goal for the month, with no scores and no ranking.</p></header>
<main class="gl">
<div class="ln" id="groups" aria-live="polite"><p class="empty">Loading...</p></div>
<noscript><p class="empty">Groups need JavaScript.</p></noscript>
${FOOTER}
</main>
<script src="/learn-group.js"></script>
<script src="/pwa.js"></script>
<script src="/track.js"></script>
</body></html>`;
}
