import { esc } from "./contributors";
import { dtop } from "./dtop";
import { FOOTER } from "./footer";
import { hideContacts } from "./privacy";
import { json, type Env } from "./types";

// Group boards (plans/052-group-boards.md). What a group gave to Paite together: verified sentences, accepted
// recordings, approved words. Whole-group numbers only. Each item counts only while its writer was a member
// (joined_at <= item time < left_at). Every query is an index range read (migration 0077); numbers are stored
// in group_counts and refreshed by the */15 cron and on demand at most every 10 minutes per group.

const REFRESH_MS = 10 * 60_000;
const MEMBER = (t: string, c: string) => `FROM group_members m JOIN ${t} x ON x.writer_id = m.writer_id AND x.${c} >= datetime(m.joined_at / 1000, 'unixepoch') AND (m.left_at IS NULL OR x.${c} < datetime(m.left_at / 1000, 'unixepoch'))`;
const TAIL = "WHERE m.group_id = ?1";
const SUMS = "SELECT count(*) AS al, coalesce(sum(x.TIME >= ?2), 0) AS mo";
/** The count queries, in order: sentences, sentence recordings, word recordings, words. ?1 group id, ?2 month start. */
export const COUNT_SQL = [
  `${SUMS.replace("TIME", "created_at")} ${MEMBER("answers", "created_at")} JOIN reviews r ON r.accepted_answer_id = x.id AND r.decision = 'accept' AND r.undone_at IS NULL ${TAIL}`,
  `${SUMS.replace("TIME", "reviewed_at")} ${MEMBER("recordings", "reviewed_at")} AND x.status = 'accepted' ${TAIL}`,
  `${SUMS.replace("TIME", "reviewed_at")} ${MEMBER("word_recordings", "reviewed_at")} AND x.status = 'accepted' ${TAIL}`,
  `${SUMS.replace("TIME", "decided_at")} ${MEMBER("word_submissions", "decided_at")} AND x.status = 'approved' ${TAIL}`,
];

const monthStart = (now: number) => new Date(now).toISOString().slice(0, 7);

type Row = { al: number; mo: number };
export async function refreshCounts(env: Env, id: number, now: number): Promise<void> {
  const m = monthStart(now);
  const r = (await env.DB.batch<Row>(COUNT_SQL.map((q) => env.DB.prepare(q).bind(id, `${m}-01 00:00:00`)))).map((x) => x.results[0]!);
  const [s, a, b, w] = r as [Row, Row, Row, Row];
  await env.DB.prepare(`INSERT INTO group_counts (group_id, sentences_month, sentences_all, recordings_month, recordings_all, words_month, words_all, month, updated_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
    ON CONFLICT (group_id) DO UPDATE SET sentences_month = excluded.sentences_month, sentences_all = excluded.sentences_all, recordings_month = excluded.recordings_month,
      recordings_all = excluded.recordings_all, words_month = excluded.words_month, words_all = excluded.words_all, month = excluded.month, updated_at = excluded.updated_at`)
    .bind(id, s.mo, s.al, a.mo + b.mo, a.al + b.al, w.mo, w.al, m, now).run();
}

/** Refreshes one group's stored numbers unless they are under 10 minutes old (and from this month). */
export async function refreshIfStale(env: Env, id: number, now: number): Promise<void> {
  const c = await env.DB.prepare("SELECT month, updated_at FROM group_counts WHERE group_id = ?1").bind(id).first<{ month: string; updated_at: number }>();
  if (!c || c.month !== monthStart(now) || now - c.updated_at >= REFRESH_MS) await refreshCounts(env, id, now);
}

// The 15-minute cron: every open group (there are few; capped at 200).
export async function refreshAllBoards(env: Env, now: number): Promise<number> {
  const { results } = await env.DB.prepare("SELECT id FROM groups WHERE closed_at IS NULL ORDER BY id LIMIT 200").all<{ id: number }>();
  for (const g of results) await refreshCounts(env, g.id, now);
  return results.length;
}

type C = { sentences_month: number; sentences_all: number; recordings_month: number; recordings_all: number; words_month: number; words_all: number; month: string };
/** What the group page shows. Whole-group numbers; this month counts only if the stored month is the current one. */
export async function board(env: Env, id: number, now: number) {
  const c = await env.DB.prepare("SELECT sentences_month, sentences_all, recordings_month, recordings_all, words_month, words_all, month FROM group_counts WHERE group_id = ?1").bind(id).first<C>();
  const cur = !!c && c.month === monthStart(now);
  return {
    month: { sentences: cur ? c!.sentences_month : 0, recordings: cur ? c!.recordings_month : 0, words: cur ? c!.words_month : 0 },
    all: { sentences: c?.sentences_all ?? 0, recordings: c?.recordings_all ?? 0, words: c?.words_all ?? 0 },
  };
}

/** POST /review/api/groups/hide {id, hidden?}: a reviewer takes a group off (or back onto) the public wall. */
export async function handleGroupsReview(pathname: string, method: string, b: Record<string, unknown>, env: Env): Promise<Response | null> {
  if (pathname !== "/review/api/groups/hide" || method !== "POST") return null;
  if (!Number.isInteger(b.id) || (b.id as number) < 1 || (b.hidden !== undefined && typeof b.hidden !== "boolean")) return json({ error: "bad_request" }, 400);
  const hidden = b.hidden === false ? 0 : 1;
  const r = await env.DB.prepare("UPDATE groups SET wall_hidden = ?2 WHERE id = ?1").bind(b.id, hidden).run();
  return r.meta.changes ? json({ ok: true, hidden: hidden === 1 }) : json({ error: "not_found" }, 404);
}

// ---------------------------------------------------------------------------------------------------- the public wall

const n = (v: number, one: string, many: string) => `${v} ${v === 1 ? one : many}`;
export async function renderWall(env: Env, live = ""): Promise<string> {
  const { results } = await env.DB.prepare(`SELECT g.id, g.name, g.blurb, (SELECT count(*) FROM group_members WHERE group_id = g.id AND left_at IS NULL) AS members,
      coalesce(c.sentences_all, 0) AS s, coalesce(c.recordings_all, 0) AS r, coalesce(c.words_all, 0) AS w
    FROM groups g LEFT JOIN group_counts c ON c.group_id = g.id WHERE g.public = 1 AND g.wall_hidden = 0 AND g.closed_at IS NULL ORDER BY g.name COLLATE NOCASE, g.id`)
    .all<{ id: number; name: string; blurb: string | null; members: number; s: number; r: number; w: number }>();
  const cards = results.map((g) => `<div class="gp-card"><b>${esc(hideContacts(g.name))}</b>${g.blurb ? `<span class="gp-meta">${esc(hideContacts(g.blurb))}</span>` : ""}<small>${n(g.members, "person", "people")} · ${n(g.s, "verified sentence", "verified sentences")} · ${n(g.r, "recording", "recordings")} · ${n(g.w, "word", "words")}</small></div>`).join("");
  const desc = "Families, classes and fellowships adding Paite together.";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Groups helping Paite · Paite Daily</title>
<meta name="theme-color" content="#f5f1e8">
<meta name="description" content="${desc}">
<link rel="canonical" href="https://paite.lamkalabs.com/groups">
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
${dtop("groups")}
<header class="hero"><div class="hero-nav"><a class="back" href="/learn"><span aria-hidden="true">&larr;</span> Learn</a></div><h1>Groups helping Paite</h1><p>${desc}</p></header>
<main class="gl">
<div class="ln">${cards || '<p class="empty">No groups have joined the wall yet.</p>'}<p><a class="ln-b ln-go" href="/learn/group">Start a group</a></p>${live && `<p class="ln-read">${live}</p>`}</div>
${FOOTER}
</main>
<script src="/pwa.js"></script>
<script src="/track.js"></script>
</body></html>`;
}
