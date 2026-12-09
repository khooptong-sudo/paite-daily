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

export const KINDS = ["family", "school", "church", "clan", "other"];
const KIND_NAME: Record<string, string> = { family: "Family", school: "School or class", church: "Church or fellowship", clan: "Clan", other: "Other" };
const n = (v: number, one: string, many: string) => `${v} ${v === 1 ? one : many}`;
const SITE = "https://paite.lamkalabs.com";
type GRow = { id: number; name: string; blurb: string | null; kind: string; members: number; s: number; r: number; w: number; sm: number; rm: number; wm: number; month: string | null };
/** Public, not hidden, open groups: one query, stored counts only. `where` adds a kind or id filter on ?1. */
const rows = async (env: Env, where: string, arg: string | number | null): Promise<GRow[]> => (await env.DB.prepare(
  `SELECT g.id, g.name, g.blurb, g.kind, (SELECT count(*) FROM group_members WHERE group_id = g.id AND left_at IS NULL) AS members,
      coalesce(c.sentences_all, 0) AS s, coalesce(c.recordings_all, 0) AS r, coalesce(c.words_all, 0) AS w,
      coalesce(c.sentences_month, 0) AS sm, coalesce(c.recordings_month, 0) AS rm, coalesce(c.words_month, 0) AS wm, c.month
    FROM groups g LEFT JOIN group_counts c ON c.group_id = g.id WHERE g.public = 1 AND g.wall_hidden = 0 AND g.closed_at IS NULL${where} ORDER BY g.name COLLATE NOCASE, g.id LIMIT 500`)
  .bind(...(arg === null ? [] : [arg])).all<GRow>()).results;

function shell(title: string, desc: string, path: string, h1: string, lead: string, main: string, status = 200): Response {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)} · Paite Daily</title>
<meta name="theme-color" content="#f5f1e8">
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
</head>
<body class="cp blue">
${dtop("groups")}
<header class="hero"><div class="hero-nav"><a class="back" href="/learn"><span aria-hidden="true">&larr;</span> Learn</a></div><h1>${esc(h1)}</h1><p>${esc(lead)}</p></header>
<main class="gl">
<div class="ln">${main}</div>
${FOOTER}
</main>
<script src="/pwa.js"></script>
<script src="/track.js"></script>
</body></html>`;
  return new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": status === 200 ? "public, max-age=60" : "no-store" } });
}

const nm = (g: GRow) => esc(hideContacts(g.name));
const line = (g: GRow) => (g.blurb ? `<span class="gp-meta">${esc(hideContacts(g.blurb))}</span>` : "");
const KIND_LINKS: [string, string][] = [["All", "/groups"], ["Schools", "/groups?kind=school"], ["Churches", "/groups?kind=church"], ["Clans", "/groups?kind=clan"], ["Families", "/groups?kind=family"]];
const START = '<p><a class="ln-b ln-go" href="/learn/group">Start a group</a></p>';

/** The /groups wall: every public group, or one kind with ?kind=. Sorted by name. */
export async function renderWall(env: Env, live = "", kind = ""): Promise<Response> {
  const k = KINDS.includes(kind) ? kind : "";
  const results = await rows(env, k ? " AND g.kind = ?1" : "", k || null);
  const cards = results.map((g) => `<a class="gp-card" href="/groups/${g.id}"><b>${nm(g)}</b>${line(g)}<small>${n(g.members, "person", "people")} · ${n(g.s, "verified sentence", "verified sentences")} · ${n(g.r, "recording", "recordings")} · ${n(g.w, "word", "words")}</small></a>`).join("");
  const desc = "Families, classes and fellowships adding Paite together.";
  const filters = `<p class="ln-quiet gp-kinds">${KIND_LINKS.map(([t, h]) => (h === (k ? `/groups?kind=${k}` : "/groups") ? `<b>${t}</b>` : `<a href="${h}">${t}</a>`)).join(" · ")}</p><p class="ln-quiet">Boards: <a href="/groups/schools">Schools</a> · <a href="/groups/clans">Clans</a></p>`;
  return shell("Groups helping Paite", desc, k ? `/groups?kind=${k}` : "/groups", "Groups helping Paite", desc,
    `${filters}${cards || '<p class="empty">No groups have joined the wall yet.</p>'}${START}${live && `<p class="ln-read">${live}</p>`}`);
}

const BOARDS: Record<string, { kind: string; title: string; none: string }> = { schools: { kind: "school", title: "Schools", none: "No schools have joined yet." }, clans: { kind: "clan", title: "Clans", none: "No clans have joined yet." } };

/** /groups/schools and /groups/clans: ranked by the stored all-time total, or by this month with ?period=month. Groups, not people. */
async function renderBoard(env: Env, which: string, month: boolean, now: number): Promise<Response> {
  const b = BOARDS[which]!, cur = monthStart(now);
  const list = (await rows(env, " AND g.kind = ?1", b.kind)).map((g) => {
    const inMonth = g.month === cur;
    const s = month ? (inMonth ? g.sm : 0) : g.s, r = month ? (inMonth ? g.rm : 0) : g.r, w = month ? (inMonth ? g.wm : 0) : g.w;
    return { g, s, r, w, t: s + r + w };
  }).sort((a, c) => c.t - a.t || a.g.name.localeCompare(c.g.name) || a.g.id - c.g.id);
  const path = `/groups/${which}`;
  const toggle = month ? `<a href="${path}">All time</a> · <b>This month</b>` : `<b>All time</b> · <a href="${path}?period=month">This month</a>`;
  const items = list.map((x, i) => `<li class="gp-card"><b>${i + 1}. ${nm(x.g)}</b>${line(x.g)}<small>${n(x.g.members, "person", "people")} · ${n(x.s, "verified sentence", "verified sentences")} · ${n(x.r, "recording", "recordings")} · ${n(x.w, "word", "words")}</small></li>`).join("");
  return shell(`${b.title} helping Paite`, `${b.title} adding Paite together, ranked as groups.`, month ? `${path}?period=month` : path, `${b.title} helping Paite`,
    "Groups, not people: every group counts together. Every sentence is checked by a Paite speaker.",
    `<p class="ln-quiet">${toggle}</p>${items ? `<ol class="gp-board-list" style="list-style:none;margin:0;padding:0;display:grid;gap:10px">${items}</ol>` : `<p class="empty">${b.none}</p>`}${START}<p class="ln-quiet"><a href="/groups">All groups</a></p>`);
}

const notFound = () => shell("Group not found", "No group is here.", "/groups", "Group not found", "This group is not on the wall.", '<p><a class="ln-b" href="/groups">All groups</a></p>', 404);

/** GET /groups/<...>: the boards and one public group. Null when the path is not one of these. */
export async function renderGroupPage(env: Env, url: URL, now: number): Promise<Response | null> {
  const rest = url.pathname.slice("/groups/".length);
  if (rest === "schools" || rest === "clans") return renderBoard(env, rest, url.searchParams.get("period") === "month", now);
  if (!/^\d{1,9}$/.test(rest)) return notFound();
  const g = (await rows(env, " AND g.id = ?1", Number(rest)))[0];
  if (!g) return notFound();
  const cur = g.month === monthStart(now);
  const nums = (s: number, r: number, w: number) => `${n(s, "verified sentence", "verified sentences")} · ${n(r, "recording", "recordings")} · ${n(w, "word", "words")}`;
  return shell(`${hideContacts(g.name)}`, `${hideContacts(g.name)} is adding Paite with a group.`, `/groups/${g.id}`, hideContacts(g.name), g.blurb ? hideContacts(g.blurb) : "A group helping Paite.",
    `<p class="gp-meta">${esc(KIND_NAME[g.kind] ?? "Other")} · ${n(g.members, "person", "people")}</p><p><b>This month</b><br>${nums(cur ? g.sm : 0, cur ? g.rm : 0, cur ? g.wm : 0)}</p><p><b>All time</b><br>${nums(g.s, g.r, g.w)}</p><p class="ln-quiet">Counted for the whole group. Every sentence is checked by a Paite speaker.</p><p><a class="ln-b ln-go" href="/learn/group">Join with the code from your group leader</a></p><p class="ln-quiet"><a href="/groups">All groups</a></p>`);
}
