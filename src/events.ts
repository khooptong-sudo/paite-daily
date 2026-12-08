import { esc } from "./contributors";
import { dtop } from "./dtop";
import { FOOTER } from "./footer";
import { accountSession } from "./login";
import { hideContacts } from "./privacy";
import { PACKS } from "./say";
import { normaliseEnglish } from "./text";
import { json, type Env } from "./types";

// Events (plans/053-events.md). Dated community pushes with one landing page each. The table is `campaigns`
// (`events` is the visitor-analytics table). Counts are stored in campaign_counts / campaign_group_counts and
// refreshed by the */15 cron for events that are running or ended in the last day; a page view counts nothing.
// Entries are the normal site items, so every existing review rule applies. Nothing here writes Paite.

const SITE = "https://paite.lamkalabs.com";
const DAY = 86_400_000, IST = 330 * 60_000;

export type Campaign = { id: number; slug: string; title: string; kind: "sentences" | "writing" | "words"; intro: string; starts_at: number; ends_at: number; goal: number; say_pack: string | null; status: string };
const COLS = "id, slug, title, kind, intro, starts_at, ends_at, goal, say_pack, status";

// ---------------------------------------------------------------------------------------------------- counts

const T = (p: string) => `datetime(${p} / 1000, 'unixepoch')`;
const IN_TEXT = (c: string) => `${c} >= ${T("?2")} AND ${c} <= ${T("?3")}`;
const MEMBER_TEXT = (c: string) => `${c} >= datetime(m.joined_at / 1000, 'unixepoch') AND (m.left_at IS NULL OR ${c} < datetime(m.left_at / 1000, 'unixepoch'))`;
const MEMBER_MS = (c: string) => `${c} >= m.joined_at AND (m.left_at IS NULL OR ${c} < m.left_at)`;
const G = "SELECT m.group_id AS g, count(*) AS n FROM group_members m JOIN groups gr ON gr.id = m.group_id AND gr.closed_at IS NULL JOIN";
/** The count queries per kind. ?1 event id, ?2 start (ms), ?3 end (ms). Every one is an index range read (migration 0078). */
export const COUNT_SQL: Record<Campaign["kind"], string[]> = {
  sentences: [`SELECT count(*) AS n FROM reviews WHERE decision = 'accept' AND undone_at IS NULL AND ${IN_TEXT("created_at")}`],
  words: [
    `SELECT count(*) AS n FROM word_submissions WHERE status = 'approved' AND ${IN_TEXT("decided_at")}`,
    "SELECT count(*) AS n FROM nw_proposals WHERE status = 'recommended' AND reviewed_at >= ?2 AND reviewed_at <= ?3",
  ],
  // Entered while the event ran (the checkbox only exists then), so the publish date is not filtered.
  writing: ["SELECT count(*) AS n FROM writings WHERE campaign_id = ?1 AND status = 'published'"],
};
/** The same items made by group members while members (plan 052 rules), per group. */
export const GROUP_SQL: Record<Campaign["kind"], string[]> = {
  sentences: [`${G} answers x ON x.writer_id = m.writer_id AND ${IN_TEXT("x.created_at")} AND ${MEMBER_TEXT("x.created_at")} JOIN reviews r ON r.accepted_answer_id = x.id AND r.decision = 'accept' AND r.undone_at IS NULL GROUP BY m.group_id`],
  words: [
    `${G} word_submissions x ON x.writer_id = m.writer_id AND x.status = 'approved' AND ${IN_TEXT("x.decided_at")} AND ${MEMBER_TEXT("x.decided_at")} GROUP BY m.group_id`,
    `${G} nw_proposals x ON x.writer_id = m.writer_id AND x.status = 'recommended' AND x.reviewed_at >= ?2 AND x.reviewed_at <= ?3 AND ${MEMBER_MS("x.reviewed_at")} GROUP BY m.group_id`,
  ],
  writing: [`${G} writings x ON x.campaign_id = ?1 AND x.status = 'published' AND x.writer_id = m.writer_id AND ${MEMBER_MS("x.published_at")} GROUP BY m.group_id`],
};

/** Binds as many of (id, start, end) as the query names (D1 refuses extra bindings). */
export const binds = (q: string, v: number[]) => v.slice(0, Math.max(...[...q.matchAll(/\?(\d)/g)].map((m) => Number(m[1]))));

/** How many of the pack's lines have a verified sentence (an indexed lookup by english_key). */
async function packDone(env: Env, packId: string): Promise<number | null> {
  const pack = PACKS.find((p) => p.id === packId);
  if (!pack) return null;
  const keys = pack.phrases.map(normaliseEnglish);
  const r = await env.DB.prepare(`SELECT count(*) AS n FROM sentences WHERE english_key IN (${keys.map((_, i) => `?${i + 1}`).join(",")}) AND status = 'verified'`).bind(...keys).first<{ n: number }>();
  return r?.n ?? 0;
}

export async function refreshCampaign(env: Env, c: Campaign, now: number): Promise<void> {
  const bind = [c.id, c.starts_at, c.ends_at];
  const run = (qs: string[]) => env.DB.batch<Record<string, number>>(qs.map((q) => env.DB.prepare(q).bind(...binds(q, bind))));
  const total = (await run(COUNT_SQL[c.kind])).reduce((n, r) => n + (r.results[0]?.n ?? 0), 0);
  const groups = new Map<number, number>();
  for (const r of await run(GROUP_SQL[c.kind])) for (const x of r.results) groups.set(x.g!, (groups.get(x.g!) ?? 0) + x.n!);
  const pack = c.kind === "sentences" && c.say_pack ? await packDone(env, c.say_pack) : null;
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO campaign_counts (campaign_id, total, pack_done, updated_at) VALUES (?1, ?2, ?3, ?4)
      ON CONFLICT (campaign_id) DO UPDATE SET total = excluded.total, pack_done = excluded.pack_done, updated_at = excluded.updated_at`).bind(c.id, total, pack, now),
    env.DB.prepare("DELETE FROM campaign_group_counts WHERE campaign_id = ?1").bind(c.id),
    ...[...groups].map(([g, n]) => env.DB.prepare("INSERT INTO campaign_group_counts (campaign_id, group_id, total) VALUES (?1, ?2, ?3)").bind(c.id, g, n)),
  ]);
}

/** The 15-minute cron: events that are running or ended within the last day. */
export async function refreshRunning(env: Env, now: number): Promise<number> {
  const { results } = await env.DB.prepare(`SELECT ${COLS} FROM campaigns WHERE status = 'published' AND ends_at >= ?1 AND starts_at <= ?2 ORDER BY id LIMIT 20`).bind(now - DAY, now).all<Campaign>();
  for (const c of results) await refreshCampaign(env, c, now);
  return results.length;
}

// ---------------------------------------------------------------------------------------------------- helpers other pages use

/** Running events (published, between their dates), earliest first. */
export async function runningEvents(env: Env, now: number, kind?: Campaign["kind"]): Promise<{ id: number; slug: string; title: string }[]> {
  const { results } = await env.DB.prepare(`SELECT id, slug, title FROM campaigns WHERE status = 'published' AND ends_at >= ?1 AND starts_at <= ?1 ${kind ? "AND kind = ?2" : ""} ORDER BY starts_at, id LIMIT 5`)
    .bind(...(kind ? [now, kind] : [now])).all<{ id: number; slug: string; title: string }>();
  return results;
}
/** The quiet "On now: ..." line (home, /learn, /groups); empty while nothing runs. */
export async function nowLine(env: Env, now: number): Promise<string> {
  const e = (await runningEvents(env, now))[0];
  return e ? `<a href="/events/${esc(e.slug)}">On now: ${esc(e.title)}</a>` : "";
}
/** An event a writer may enter a piece into: a running writing event. */
export async function enterableEvent(env: Env, id: number, now: number): Promise<boolean> {
  return !!(await env.DB.prepare("SELECT 1 AS x FROM campaigns WHERE id = ?1 AND status = 'published' AND kind = 'writing' AND starts_at <= ?2 AND ends_at >= ?2").bind(id, now).first());
}

// ---------------------------------------------------------------------------------------------------- admin (owner only; admin.ts checks)

const SLUG = /^[a-z0-9-]{3,40}$/;
export async function handleEventsAdmin(pathname: string, method: string, b: Record<string, unknown>, env: Env, owner: boolean, email: string, now: number): Promise<Response | null> {
  if (!pathname.startsWith("/admin/api/events")) return null;
  if (!owner) return json({ error: "owner_only" }, 403);
  if (pathname === "/admin/api/events" && method === "GET") {
    const { results } = await env.DB.prepare(`SELECT ${COLS} FROM campaigns ORDER BY starts_at DESC, id DESC LIMIT 100`).all<Campaign>();
    return json({ events: results, packs: PACKS.map((p) => p.id) });
  }
  if (method !== "POST") return json({ error: "not_found" }, 404);
  const bad = (message: string) => json({ error: "bad_request", message }, 400);
  if (pathname === "/admin/api/events/highlight") {
    if (!Number.isInteger(b.campaignId) || !Number.isInteger(b.writingId) || typeof b.on !== "boolean") return bad("Bad request.");
    if (b.on) {
      const r = await env.DB.prepare("INSERT OR IGNORE INTO campaign_highlights (campaign_id, writing_id, by, at) SELECT ?1, id, ?3, ?4 FROM writings WHERE id = ?2 AND campaign_id = ?1 AND status = 'published'").bind(b.campaignId, b.writingId, email, now).run();
      if (!r.meta.changes && !(await env.DB.prepare("SELECT 1 AS x FROM campaign_highlights WHERE campaign_id = ?1 AND writing_id = ?2").bind(b.campaignId, b.writingId).first())) return json({ error: "not_found" }, 404);
    } else await env.DB.prepare("DELETE FROM campaign_highlights WHERE campaign_id = ?1 AND writing_id = ?2").bind(b.campaignId, b.writingId).run();
    return json({ ok: true });
  }
  if (pathname !== "/admin/api/events/save") return json({ error: "not_found" }, 404);
  const s = (k: string) => (typeof b[k] === "string" ? (b[k] as string).trim() : "");
  const slug = s("slug"), title = s("title"), intro = s("intro"), kind = s("kind"), status = s("status");
  const pack = b.sayPack === null || b.sayPack === undefined || b.sayPack === "" ? null : b.sayPack;
  if (!SLUG.test(slug)) return bad("The address is 3 to 40 letters, numbers or dashes.");
  if (title.length < 3 || title.length > 80) return bad("The title is 3 to 80 characters.");
  if (!["sentences", "writing", "words"].includes(kind)) return bad("Choose a kind.");
  if (intro.length > 600) return bad("The intro is at most 600 characters.");
  if (!["draft", "published"].includes(status)) return bad("Choose a status.");
  if (!Number.isInteger(b.startsAt) || !Number.isInteger(b.endsAt) || (b.endsAt as number) <= (b.startsAt as number)) return bad("The end must be after the start.");
  if (!Number.isInteger(b.goal) || (b.goal as number) < 1 || (b.goal as number) > 1_000_000) return bad("The goal is a whole number from 1 to 1000000.");
  if (pack !== null && (kind !== "sentences" || !PACKS.some((p) => p.id === pack))) return bad("The say pack must be a starter pack, on a sentences event.");
  try {
    if (b.id !== undefined && b.id !== null) {
      if (!Number.isInteger(b.id)) return bad("Bad request.");
      const r = await env.DB.prepare("UPDATE campaigns SET slug = ?2, title = ?3, kind = ?4, intro = ?5, starts_at = ?6, ends_at = ?7, goal = ?8, say_pack = ?9, status = ?10, updated_at = ?11 WHERE id = ?1")
        .bind(b.id, slug, title, kind, intro, b.startsAt, b.endsAt, b.goal, pack, status, now).run();
      return r.meta.changes ? json({ ok: true, id: b.id }) : json({ error: "not_found" }, 404);
    }
    const r = await env.DB.prepare("INSERT INTO campaigns (slug, title, kind, intro, starts_at, ends_at, goal, say_pack, status, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10) RETURNING id")
      .bind(slug, title, kind, intro, b.startsAt, b.endsAt, b.goal, pack, status, now).first<{ id: number }>();
    return json({ ok: true, id: r!.id });
  } catch (e) {
    if (/UNIQUE/i.test(String(e))) return json({ error: "slug_taken", message: "That address is already used." }, 409);
    throw e;
  }
}

// ---------------------------------------------------------------------------------------------------- pages

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const ist = (ms: number) => new Date(ms + IST);
/** "18–25 December"; across months "28 December – 3 January". India Standard Time dates. */
export function dates(a: number, b: number): string {
  const x = ist(a), y = ist(b);
  if (x.getUTCMonth() === y.getUTCMonth() && x.getUTCFullYear() === y.getUTCFullYear()) return x.getUTCDate() === y.getUTCDate() ? `${x.getUTCDate()} ${MONTHS[x.getUTCMonth()]}` : `${x.getUTCDate()}–${y.getUTCDate()} ${MONTHS[y.getUTCMonth()]}`;
  return `${x.getUTCDate()} ${MONTHS[x.getUTCMonth()]} – ${y.getUTCDate()} ${MONTHS[y.getUTCMonth()]}`;
}
const days = (ms: number) => { const n = Math.max(1, Math.ceil(ms / DAY)); return `${n} ${n === 1 ? "day" : "days"}`; };
export const bucket = (c: Pick<Campaign, "starts_at" | "ends_at">, now: number): "now" | "coming" | "past" => (now > c.ends_at ? "past" : now < c.starts_at ? "coming" : "now");
export function stateLine(c: Pick<Campaign, "starts_at" | "ends_at">, now: number): string {
  const b = bucket(c, now);
  return b === "past" ? "Ended" : b === "coming" ? `Starts in ${days(c.starts_at - now)}` : `On now: ${days(c.ends_at - now)} left`;
}

function shell(title: string, desc: string, path: string, on: string, back: [string, string], h1: string, lead: string, main: string, scripts: string): string {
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
<link rel="stylesheet" href="/learn.css">
<link rel="stylesheet" href="/events.css">
</head>
<body class="cp blue">
${dtop(on as never)}
<header class="hero"><div class="hero-nav"><a class="back" href="${back[0]}"><span aria-hidden="true">&larr;</span> ${back[1]}</a></div><h1>${esc(h1)}</h1><p>${esc(lead)}</p></header>
<main class="gl">
<div class="ln">${main}</div>
${FOOTER}
</main>
${scripts}<script src="/pwa.js"></script>
<script src="/track.js"></script>
</body></html>`;
}

export async function renderEvents(env: Env, now: number): Promise<string> {
  const { results } = await env.DB.prepare(`SELECT ${COLS} FROM campaigns WHERE status = 'published' ORDER BY starts_at DESC, id DESC LIMIT 100`).all<Campaign>();
  const card = (c: Campaign) => `<a class="gp-card" href="/events/${esc(c.slug)}"><b>${esc(c.title)}</b><span class="gp-meta">${dates(c.starts_at, c.ends_at)} · ${stateLine(c, now)}</span><small>${esc(c.intro.split(/(?<=[.!?])\s/)[0] ?? "")}</small></a>`;
  const part = (h: string, list: Campaign[]) => (list.length ? `<h2>${h}</h2>${list.map(card).join("")}` : "");
  const by = (k: string) => results.filter((c) => bucket(c, now) === k);
  const body = part("Now", by("now")) + part("Coming up", by("coming").reverse()) + part("Past", by("past"));
  return shell("Events", "Dated pushes with one thing to do and a goal we share.", "/events", "events", ["/learn", "Learn"], "Events", "Dated pushes with one thing to do and a goal we share.", body || '<p class="empty">No events yet.</p>', "");
}

export async function renderEvent(env: Env, slug: string, req: Request, now: number): Promise<string | null> {
  const c = await env.DB.prepare(`SELECT ${COLS} FROM campaigns WHERE slug = ?1 AND status = 'published'`).bind(slug).first<Campaign>();
  if (!c) return null;
  const me = await accountSession(req, env, now);
  const [cnt, mine, entries] = await Promise.all([
    env.DB.prepare("SELECT total, pack_done FROM campaign_counts WHERE campaign_id = ?1").bind(c.id).first<{ total: number; pack_done: number | null }>(),
    me ? env.DB.prepare(`SELECT g.name, coalesce(k.total, 0) AS total FROM group_members m JOIN groups g ON g.id = m.group_id AND g.closed_at IS NULL LEFT JOIN campaign_group_counts k ON k.group_id = g.id AND k.campaign_id = ?2
        WHERE m.writer_id = ?1 AND m.left_at IS NULL ORDER BY g.name COLLATE NOCASE, g.id LIMIT 20`).bind(me.writerId, c.id).all<{ name: string; total: number }>() : null,
    c.kind === "writing" ? env.DB.prepare(`SELECT w.id, w.title, w.slug, r.name, h.writing_id IS NOT NULL AS hl FROM writings w JOIN writers r ON r.id = w.writer_id
        LEFT JOIN campaign_highlights h ON h.campaign_id = w.campaign_id AND h.writing_id = w.id WHERE w.campaign_id = ?1 AND w.status = 'published' ORDER BY hl DESC, w.published_at DESC LIMIT 20`).bind(c.id).all<{ id: number; title: string; slug: string | null; name: string; hl: number }>() : null,
  ]);
  const total = cnt?.total ?? 0, pct = Math.min(100, Math.round((total / c.goal) * 100));
  const b = bucket(c, now), when = dates(c.starts_at, c.ends_at), url = `${SITE}/events/${c.slug}`;
  const pack = c.say_pack ? PACKS.find((p) => p.id === c.say_pack) : undefined;
  const unit = c.kind === "sentences" ? "verified sentences" : c.kind === "writing" ? "stories" : "words";
  const todo = c.kind === "sentences" ? `<a class="ln-b ln-go" href="${pack ? `/say#${esc(pack.id)}` : "/"}">Translate ${esc(pack?.title ?? "")} sentences</a><a class="ln-b" href="/record/">Record</a>`.replace("Translate  sentences", "Translate sentences")
    : c.kind === "writing" ? '<a class="ln-b ln-go" href="/write">Write your story</a>' : '<a class="ln-b ln-go" href="/new-words">Propose a word</a>';
  const list = entries ? `<h2>Stories</h2>${entries.results.length ? `<ul class="gp-m ev-entries" data-eid="${c.id}">${entries.results.map((e) => `<li data-wid="${e.id}"><span>${e.slug ? `<a href="/writings/${esc(e.slug)}">${esc(hideContacts(e.title))}</a>` : esc(hideContacts(e.title))} <small>${esc(hideContacts(e.name))}</small>${e.hl ? ' <span class="ev-hl">Highlighted</span>' : ""}</span></li>`).join("")}</ul>` : '<p class="empty">No stories yet.</p>'}` : "";
  const groups = mine?.results.length ? `<h2>Your groups</h2>${mine.results.map((g) => `<div class="gp-card"><b>${esc(hideContacts(g.name))}</b><small>${g.total} ${unit} in this event</small></div>`).join("")}` : "";
  const main = `<p class="ev-state">${stateLine(c, now)}</p>
${c.intro ? `<p>${esc(c.intro)}</p>` : ""}
<h2>What to do</h2>${b === "past" ? "<p>This event has ended. Thank you to everyone who took part.</p>" : todo}
<h2>Our goal</h2><div class="gp-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${c.goal}" aria-valuenow="${Math.min(total, c.goal)}" aria-label="Progress"><span style="width:${pct}%"></span></div>
<p>${total} / ${c.goal} ${unit}</p>${pack && cnt?.pack_done != null ? `<p class="gp-meta">${cnt.pack_done} of ${pack.phrases.length} ${esc(pack.title)} lines are now verified.</p>` : ""}
${groups}${list}
<p><button type="button" class="ln-b" id="ev-share" data-title="${esc(c.title)}" data-dates="${esc(when)}" data-goal="${esc(`Goal: ${c.goal} ${unit}`)}" data-slug="${esc(c.slug)}" data-url="${esc(url)}">Share</button></p><p class="dy-st" id="ev-st" role="status" aria-live="polite"></p>`;
  return shell(c.title, c.intro || c.title, `/events/${c.slug}`, "events", ["/events", "Events"], c.title, `${when} · ${stateLine(c, now)}`, main, '<script src="/sharecard.js"></script><script src="/events.js"></script>');
}

/** GET /events and /events/<slug>. Null when the path is not an events page (or the slug is a draft or unknown: a 404). */
export async function handleEventsPage(req: Request, env: Env, now: number): Promise<Response | null> {
  const { pathname } = new URL(req.url);
  if (req.method !== "GET" || (pathname !== "/events" && !pathname.startsWith("/events/"))) return null;
  const html = (s: string) => new Response(s, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
  if (pathname === "/events" || pathname === "/events/") return html(await renderEvents(env, now));
  const m = /^\/events\/([a-z0-9-]{3,40})$/.exec(pathname);
  const page = m ? await renderEvent(env, m[1]!, req, now) : null;
  return page ? html(page) : null;
}
