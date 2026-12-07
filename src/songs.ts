import { isOwner } from "./access";
import { CC_BY, recordConsent, TERMS, withdrawConsent } from "./consent";
import { esc } from "./contributors";
import { dtop } from "./dtop";
import { FOOTER } from "./footer";
import { cleanText } from "./text";
import { json, type Contributor, type Env } from "./types";
import { slugify, type Writer } from "./writings";

// La Lehkhiak (plans/041-la-lehkhiak.md): song lyrics in Paite, translated line by line by writers,
// checked by reviewers, read at /la. Songs with open_data = 0 never leave the site.

export type Part = { part: string; lines: string[] };
const LABEL = /^(?:(?:verse|chorus|refrain|bridge|intro|outro|pre-?chorus|chang|sakkik|kaikhawm)\s*\d*|\d{1,2})\s*[.:)]?$|^[^:]{1,24}:$/i;
const MAX_LINES = 400, MAX_PAITE = 300, MAX_ENGLISH = 300;

/** Blank lines split the lyrics into parts. A first line that is a label becomes the part's name; other parts are Verse 1, Verse 2 ... */
export function parseLyrics(text: string): Part[] {
  const parts: Part[] = [];
  let unlabelled = 0;
  for (const block of text.replace(/\r/g, "").split(/\n[ \t]*\n/)) {
    const lines = block.split("\n").map((l) => l.trim().replace(/\s+/g, " ")).filter(Boolean);
    if (!lines.length) continue;
    const name = LABEL.test(lines[0]) ? lines.shift()!.replace(/[.:)]+$/, "").trim() : null;
    if (!lines.length) continue;
    parts.push({ part: name || `Verse ${++unlabelled}`, lines });
  }
  return parts;
}

const bad = (message = "Please check what you wrote and try again.", error = "bad_request", status = 400) => json({ error, message }, status);
/** Blank or missing is null; too long or with control characters is undefined (refuse). */
const opt = (v: unknown, max: number): string | null | undefined =>
  v === undefined || v === null || (typeof v === "string" && !v.trim()) ? null : cleanText(v, max) ?? undefined;
const goodLink = (v: string) => { try { return /^https?:$/.test(new URL(v).protocol) && !/\s/.test(v); } catch { return false; } };
const FIELDS = [["title_en", 120], ["lyricist", 120], ["composer", 120], ["singer", 120], ["source", 200]] as const;

async function uniqueSlug(env: Env, title: string): Promise<string> {
  const base = slugify(title, "song");
  for (let i = 1; i < 50; i++) {
    const s = i === 1 ? base : `${base}-${i}`;
    if (s !== "translate" && !(await env.DB.prepare("SELECT 1 FROM songs WHERE slug = ?1").bind(s).first())) return s;
  }
  return `${base}-${crypto.randomUUID().slice(0, 8)}`;
}

const COUNTS = "COUNT(l.id) AS lines, COALESCE(SUM(l.status = 'open'), 0) AS open, COALESCE(SUM(l.status = 'translated'), 0) AS translated, COALESCE(SUM(l.status = 'approved'), 0) AS approved";
const ROUTE = /^\/(\d{1,9})(?:\/(lines|line|suggestion|publish|withdraw|meta))?$/;

/** Translators, under /write/api/songs. */
export async function handleSongsWriter(env: Env, w: Writer, method: string, sub: string, b: Record<string, unknown>, now: number): Promise<Response | null> {
  if (sub === "/songs" && method === "GET") {
    const { results } = await env.DB.prepare(`SELECT s.id, s.title, s.title_en, s.singer, ${COUNTS} FROM songs s LEFT JOIN song_lines l ON l.song_id = s.id WHERE s.status = 'translating' GROUP BY s.id ORDER BY s.id DESC`).all();
    return json({ songs: results });
  }
  const m = /^\/songs\/(\d{1,9})(?:\/(lines))?$/.exec(sub);
  if (!m) return null;
  const id = Number(m[1]);
  const song = await env.DB.prepare("SELECT id, title, title_en, singer FROM songs WHERE id = ?1 AND status = 'translating'").bind(id).first();
  if (!song) return json({ error: "not_found" }, 404);
  const agreed = async () => !!(await env.DB.prepare("SELECT 1 FROM consents WHERE kind = 'song_translation' AND item_id = ?1 AND withdrawn_at IS NULL").bind(String(w.id)).first());
  if (!m[2] && method === "GET") {
    const { results } = await env.DB.prepare("SELECT l.n, l.part, l.paite, COALESCE((SELECT q.english FROM song_suggestions q WHERE q.line_id = l.id AND q.writer_id = ?2 AND q.status = 'pending'), l.english) AS english, l.status, l.review_note, wr.name AS translator FROM song_lines l LEFT JOIN writers wr ON wr.id = l.translator_id WHERE l.song_id = ?1 ORDER BY l.n").bind(id, w.id).all();
    return json({ song, lines: results, agreed: await agreed(), terms: TERMS.songTranslation });
  }
  if (m[2] === "lines" && method === "POST") {
    const rows = b.lines;
    if (!Array.isArray(rows) || !rows.length || rows.length > MAX_LINES) return bad();
    const todo: [number, string][] = [];
    for (const r of rows) {
      const n = (r as { n?: unknown })?.n, e = (r as { english?: unknown })?.english;
      if (!Number.isInteger(n) || typeof e !== "string") return bad();
      if (!e.trim()) continue;
      const t = cleanText(e, MAX_ENGLISH);
      if (!t) return bad(`Each English line can have up to ${MAX_ENGLISH} characters.`, "too_long");
      todo.push([n as number, t]);
    }
    const first = !(await agreed());
    if (first && b.agree !== true) return bad("Please tick the box to agree first.", "agreement_required", 403);
    const { stmts, saved } = await suggestionStatements(env, id, todo, { writerId: w.id, name: w.name }, now);
    if (first && stmts.length) stmts.unshift(recordConsent(env, { kind: "song_translation", itemId: w.id, who: "writer:" + w.id, whoName: w.name, licence: CC_BY, terms: TERMS.songTranslation, method: "checkbox", at: now }));
    if (stmts.length) await env.DB.batch(stmts);
    return json({ ok: true, saved, skipped: todo.length - saved });
  }
  return null;
}

/** Replace each person's pending suggestion on the lines they may still suggest for (not approved). */
async function suggestionStatements(env: Env, songId: number, todo: [number, string][], by: { phoneId?: string; writerId?: number; name?: string | null }, now: number): Promise<{ stmts: D1PreparedStatement[]; saved: number }> {
  const { results } = await env.DB.prepare("SELECT id, n FROM song_lines WHERE song_id = ?1 AND status <> 'approved'").bind(songId).all<{ id: number; n: number }>();
  const ids = new Map(results.map((r) => [r.n, r.id]));
  const stmts: D1PreparedStatement[] = [];
  let saved = 0;
  for (const [n, t] of todo) {
    const lineId = ids.get(n);
    if (!lineId) continue;
    saved++;
    stmts.push(
      by.writerId !== undefined
        ? env.DB.prepare("DELETE FROM song_suggestions WHERE line_id = ?1 AND writer_id = ?2 AND status = 'pending'").bind(lineId, by.writerId)
        : env.DB.prepare("DELETE FROM song_suggestions WHERE line_id = ?1 AND phone_id = ?2 AND status = 'pending'").bind(lineId, by.phoneId),
      env.DB.prepare("INSERT INTO song_suggestions (song_id, line_id, english, phone_id, writer_id, contributor_name, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)").bind(songId, lineId, t, by.phoneId ?? null, by.writerId ?? null, by.name ?? null, now),
    );
  }
  return { stmts, saved };
}

/** POST /api/song/suggest, after the contributor session check: English for song lines, held for a reviewer. */
export async function submitSongSuggestions(env: Env, phoneId: string, b: Record<string, unknown>, now: number, who?: Contributor): Promise<Response> {
  const name = who ? who.name : opt(b.name, 60);
  if (typeof b.song !== "string" || !Array.isArray(b.lines) || !b.lines.length || b.lines.length > 60 || name === undefined) return bad();
  const todo: [number, string][] = [];
  for (const r of b.lines) {
    const n = (r as { n?: unknown })?.n, e = (r as { english?: unknown })?.english;
    if (!Number.isInteger(n) || typeof e !== "string") return bad();
    if (!e.trim()) continue;
    const t = cleanText(e, MAX_ENGLISH);
    if (!t) return bad(`Each English line can have up to ${MAX_ENGLISH} characters.`, "too_long");
    todo.push([n as number, t]);
  }
  const song = await env.DB.prepare("SELECT id FROM songs WHERE slug = ?1 AND status = 'translating'").bind(b.song).first<{ id: number }>();
  if (!song) return bad("This song is not open for translation.", "closed", 409);
  const { stmts, saved } = await suggestionStatements(env, song.id, todo, { phoneId, ...(who ? { writerId: who.writerId } : {}), name }, now);
  // An account agrees once for all songs (the same item as /write/songs); a phone agrees per song.
  const item = who ? String(who.writerId) : `${song.id}:${phoneId}`;
  if (stmts.length && !(await env.DB.prepare("SELECT 1 FROM consents WHERE kind = 'song_translation' AND item_id = ?1 AND withdrawn_at IS NULL").bind(item).first()))
    stmts.push(recordConsent(env, { kind: "song_translation", itemId: item, who: who ? "writer:" + who.writerId : "phone:" + phoneId, whoName: name, licence: CC_BY, terms: TERMS.songTranslation, method: "notice", at: now }));
  if (stmts.length) await env.DB.batch(stmts);
  return json({ ok: true, saved });
}

/** Reviewers, under /review/api/songs. */
export async function handleSongsReview(env: Env, email: string, method: string, sub: string, b: Record<string, unknown>, now: number): Promise<Response | null> {
  if (sub === "/preview" && method === "POST") return json({ parts: parseLyrics(typeof b.lyrics === "string" ? b.lyrics : "") });
  if (sub === "" && method === "GET") {
    const { results } = await env.DB.prepare(`SELECT s.id, s.slug, s.title, s.title_en, s.singer, s.status, s.open_data, (SELECT COUNT(*) FROM song_suggestions q WHERE q.song_id = s.id AND q.status = 'pending') AS pending, ${COUNTS} FROM songs s LEFT JOIN song_lines l ON l.song_id = s.id GROUP BY s.id ORDER BY s.id DESC`).all();
    return json({ songs: results });
  }
  if (sub === "" && method === "POST") {
    const title = cleanText(b.title, 120), holder = cleanText(b.rights_holder, 120), evidence = cleanText(b.rights_evidence, 500);
    if (!title) return bad("Please give the song's title.");
    if (!holder || !evidence) return bad("Please say who holds the rights and how they gave permission.", "rights_required");
    const f = Object.fromEntries(FIELDS.map(([k, max]) => [k, opt(b[k], max)]));
    const year = b.year === undefined || b.year === null || b.year === "" ? null : Number(b.year);
    const link = opt(b.link, 500);
    if (Object.values(f).includes(undefined) || link === undefined || (link && !goodLink(link)) || (year !== null && !(Number.isInteger(year) && year >= 1000 && year <= 2100))) return bad("Please check the credits and the link (it must start with http:// or https://).");
    const parts = parseLyrics(typeof b.lyrics === "string" ? b.lyrics : "");
    const lines = parts.flatMap((p) => p.lines.map((paite) => ({ part: p.part, paite })));
    if (!lines.length) return bad("Please paste the lyrics.");
    if (lines.length > MAX_LINES || lines.some((l) => l.paite.length > MAX_PAITE)) return bad(`A song can have up to ${MAX_LINES} lines, each up to ${MAX_PAITE} characters.`);
    const open = b.open_data === true ? 1 : 0, slug = await uniqueSlug(env, title);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO songs (slug, title, title_en, lyricist, composer, singer, year, source, link, rights_holder, rights_evidence, open_data, added_by, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14)")
        .bind(slug, title, f.title_en, f.lyricist, f.composer, f.singer, year, f.source, link, holder, evidence, open, email, now),
      rightsConsent(env, null, holder, evidence, open, email, now),
      env.DB.prepare("UPDATE songs SET consent_id = last_insert_rowid() WHERE slug = ?1").bind(slug),
      ...lines.map((l, i) => env.DB.prepare("INSERT INTO song_lines (song_id, part, n, paite) VALUES ((SELECT id FROM songs WHERE slug = ?1), ?2, ?3, ?4)").bind(slug, l.part, i + 1, l.paite)),
    ]);
    const row = await env.DB.prepare("SELECT id FROM songs WHERE slug = ?1").bind(slug).first<{ id: number }>();
    return json({ ok: true, id: row!.id, slug, lines: lines.length });
  }
  const m = ROUTE.exec(sub);
  if (!m) return null;
  const id = Number(m[1]), act = m[2];
  const song = await env.DB.prepare("SELECT * FROM songs WHERE id = ?1").bind(id).first<{ status: string; rights_holder: string; rights_evidence: string; open_data: number }>();
  if (!song) return json({ error: "not_found" }, 404);
  if (!act && method === "GET") {
    const { results } = await env.DB.prepare("SELECT l.n, l.part, l.paite, l.english, l.status, l.review_note, l.reviewed_by, COALESCE(wr.name, NULLIF(l.translator_name, '')) AS translator FROM song_lines l LEFT JOIN writers wr ON wr.id = l.translator_id WHERE l.song_id = ?1 ORDER BY l.n").bind(id).all<{ n: number }>();
    const { results: sug } = await env.DB.prepare("SELECT q.id, l.n, q.english, q.contributor_name AS name, q.created_at AS at FROM song_suggestions q JOIN song_lines l ON l.id = q.line_id WHERE q.song_id = ?1 AND q.status = 'pending' ORDER BY q.id").bind(id).all<{ n: number }>();
    return json({ song, lines: results.map((l) => ({ ...l, suggestions: sug.filter((q) => q.n === l.n) })) });
  }
  if (method !== "POST") return null;
  if (act === "line") {
    if (song.status === "withdrawn") return bad("This song was withdrawn.", "withdrawn", 409);
    const n = b.n;
    if (!Number.isInteger(n) || (b.decision !== "approve" && b.decision !== "return")) return bad();
    const english = b.english === undefined ? undefined : cleanText(b.english, MAX_ENGLISH), paite = b.paite === undefined ? undefined : cleanText(b.paite, MAX_PAITE);
    const note = b.note === undefined || b.note === null || b.note === "" ? null : cleanText(b.note, 300);
    if (english === null || paite === null || (b.note !== undefined && b.note !== null && b.note !== "" && !note)) return bad();
    const line = await env.DB.prepare("SELECT id, english FROM song_lines WHERE song_id = ?1 AND n = ?2").bind(id, n).first<{ id: number; english: string | null }>();
    if (!line) return json({ error: "not_found" }, 404);
    if (b.use !== undefined && b.decision === "approve") {
      const q = Number.isInteger(b.use) ? await env.DB.prepare("SELECT id, english, writer_id, contributor_name FROM song_suggestions WHERE id = ?1 AND line_id = ?2 AND status = 'pending'").bind(b.use, line.id).first<{ id: number; english: string; writer_id: number | null; contributor_name: string | null }>() : null;
      if (!q) return json({ error: "not_found" }, 404);
      if (await ownSuggestion(env, email, q.id)) return json({ error: "own_submission", message: "This is your own suggestion. Another reviewer will check it." }, 409);
      const text = english ?? q.english;
      await env.DB.batch([
        env.DB.prepare("UPDATE song_lines SET paite = COALESCE(?3, paite), english = ?4, status = 'approved', translator_id = ?5, translator_name = ?6, translated_at = ?7, reviewed_by = ?8, reviewed_at = ?7, review_note = NULL WHERE id = ?1 AND song_id = ?2").bind(line.id, id, paite ?? null, text, q.writer_id, q.writer_id ? null : q.contributor_name ?? "", now, email),
        env.DB.prepare("UPDATE song_suggestions SET status = CASE WHEN id = ?2 THEN 'used' ELSE 'not_used' END, reviewed_by = ?3, reviewed_at = ?4 WHERE line_id = ?1 AND status = 'pending'").bind(line.id, q.id, email, now),
      ]);
      return json({ ok: true });
    }
    const sets = ["paite = COALESCE(?3, paite)", "english = COALESCE(?4, english)"];
    if (b.decision === "approve") {
      if (!(english ?? line.english)) return bad("This line has no English yet.", "no_english");
      await env.DB.batch([
        env.DB.prepare(`UPDATE song_lines SET ${sets}, status = 'approved', reviewed_by = ?5, reviewed_at = ?6, review_note = NULL WHERE song_id = ?1 AND n = ?2`).bind(id, n, paite ?? null, english ?? null, email, now),
        env.DB.prepare("UPDATE song_suggestions SET status = 'not_used', reviewed_by = ?2, reviewed_at = ?3 WHERE line_id = ?1 AND status = 'pending'").bind(line.id, email, now),
      ]);
    } else {
      await env.DB.prepare(`UPDATE song_lines SET ${sets}, status = 'open', reviewed_by = ?5, reviewed_at = ?6, review_note = ?7 WHERE song_id = ?1 AND n = ?2`).bind(id, n, paite ?? null, english ?? null, email, now, note).run();
    }
    return json({ ok: true });
  }
  if (act === "suggestion") {
    if (!Number.isInteger(b.id) || b.decision !== "not_used") return bad();
    const r = await env.DB.prepare("UPDATE song_suggestions SET status = 'not_used', reviewed_by = ?3, reviewed_at = ?4 WHERE id = ?1 AND song_id = ?2 AND status = 'pending'").bind(b.id, id, email, now).run();
    return r.meta.changes ? json({ ok: true }) : json({ error: "not_found" }, 404);
  }
  if (act === "publish") {
    if (song.status !== "translating") return bad("This song is not waiting to be published.", "not_translating", 409);
    const left = (await env.DB.prepare("SELECT COUNT(*) AS c FROM song_lines WHERE song_id = ?1 AND status <> 'approved'").bind(id).first<{ c: number }>())!.c;
    const any = (await env.DB.prepare("SELECT COUNT(*) AS c FROM song_lines WHERE song_id = ?1").bind(id).first<{ c: number }>())!.c;
    if (left || !any) return bad(`${left} line${left === 1 ? " is" : "s are"} not approved yet.`, "not_all_approved", 409);
    await env.DB.prepare("UPDATE songs SET status = 'published', published_at = ?2, updated_at = ?2 WHERE id = ?1").bind(id, now).run();
    return json({ ok: true });
  }
  if (act === "withdraw") {
    await env.DB.batch([
      env.DB.prepare("UPDATE songs SET status = 'withdrawn', updated_at = ?2 WHERE id = ?1").bind(id, now),
      withdrawConsent(env, "song", id, "Withdrawn by a reviewer", now),
    ]);
    return json({ ok: true });
  }
  if (act === "meta") {
    const sets: string[] = [], vals: unknown[] = [];
    const add = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = ?${vals.length + 1}`); };
    for (const [k, max] of FIELDS) if (k in b) { const v = opt(b[k], max); if (v === undefined) return bad(); add(k, v); }
    if ("year" in b) { const y = b.year === null || b.year === "" ? null : Number(b.year); if (y !== null && !(Number.isInteger(y) && y >= 1000 && y <= 2100)) return bad(); add("year", y); }
    if ("link" in b) { const l = opt(b.link, 500); if (l === undefined || (l && !goodLink(l))) return bad("The link must start with http:// or https://."); add("link", l); }
    const rights = ["rights_holder", "rights_evidence", "open_data"].some((k) => k in b);
    const stmts: D1PreparedStatement[] = [];
    if (rights) {
      if (song.status !== "translating") return bad("The rights details cannot be changed after the song is published.", "rights_locked", 409);
      const holder = "rights_holder" in b ? cleanText(b.rights_holder, 120) : song.rights_holder, ev = "rights_evidence" in b ? cleanText(b.rights_evidence, 500) : song.rights_evidence;
      const open = "open_data" in b ? (b.open_data === true ? 1 : 0) : song.open_data;
      if (!holder || !ev) return bad("Please say who holds the rights and how they gave permission.", "rights_required");
      add("rights_holder", holder); add("rights_evidence", ev); add("open_data", open);
      stmts.push(withdrawConsent(env, "song", id, "Rights details changed", now), rightsConsent(env, id, holder, ev, open, email, now), env.DB.prepare("UPDATE songs SET consent_id = last_insert_rowid() WHERE id = ?1").bind(id));
    }
    if (!sets.length) return bad();
    add("updated_at", now);
    await env.DB.batch([env.DB.prepare(`UPDATE songs SET ${sets.join(", ")} WHERE id = ?1`).bind(id, ...vals), ...stmts]);
    return json({ ok: true });
  }
  return null;
}

/** True when a reviewer sent this suggestion themself (their linked phone or writer account). The owner is exempt, as with Pau Upa. */
async function ownSuggestion(env: Env, email: string, suggestionId: number): Promise<boolean> {
  if (isOwner(env, email)) return false;
  return !!(await env.DB.prepare(
    `SELECT 1 FROM song_suggestions q WHERE q.id = ?1 AND (
       q.phone_id IN (SELECT phone_id FROM reviewer_phones WHERE lower(reviewer_email) = ?2)
       OR q.writer_id IN (SELECT id FROM writers WHERE lower(email) = ?2))`,
  ).bind(suggestionId, email).first());
}

/** The consent row for a song's rights: the song just inserted by the statement before it (itemId null), or song `itemId`. */
function rightsConsent(env: Env, itemId: number | null, holder: string, evidence: string, open: number, email: string, now: number): D1PreparedStatement {
  return recordConsent(env, {
    kind: "song", itemId, who: "rights:" + holder, whoName: holder, licence: open ? CC_BY : "permission:read-online", method: "reviewer", evidence, recordedBy: email, at: now,
    terms: open
      ? "A reviewer recorded that the rights holder agreed these lyrics may be shown on Paite Daily and shared in the open dataset under CC BY 4.0."
      : "A reviewer recorded that the rights holder agreed these lyrics may be read on Paite Daily. Not for the open dataset.",
  });
}

// ---- Public pages

type SongRow = { id: number; slug: string; title: string; title_en: string | null; lyricist: string | null; composer: string | null; singer: string | null; year: number | null; source: string | null; link: string | null; rights_holder: string; open_data: number };

function shell(title: string, desc: string, path: string, body: string, opts: { noindex?: boolean; sitekey?: string } = {}): string {
  return `<!doctype html>
<html lang="en"${opts.sitekey ? ` data-sitekey="${esc(opts.sitekey)}"` : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)} · Paite Daily</title>
<meta name="theme-color" content="#f5f1e8">
<meta name="description" content="${esc(desc)}">${opts.noindex ? '\n<meta name="robots" content="noindex">' : ""}
<link rel="canonical" href="https://paite.lamkalabs.com${path}">
<meta property="og:site_name" content="Paite Daily">
<meta property="og:type" content="website">
<meta property="og:locale" content="en_IN">
<meta property="og:url" content="https://paite.lamkalabs.com${path}">
<meta property="og:title" content="${esc(title)} · Paite Daily">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="https://paite.lamkalabs.com/og.png?v=4">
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
<style>
.song-list{list-style:none;margin:0;padding:0;display:grid;gap:10px}
.song-list a{display:block;padding:12px 14px;border:1px solid #0002;border-radius:14px;color:inherit;text-decoration:none}
.song-list b{display:block;font-size:1.1rem}.song-list small,.credits,.sl-e,.sl-note{color:#555}
.sl-q{width:100%;font-size:1rem;padding:10px 12px;margin:0 0 14px}
.sl-part{font-size:.8rem;letter-spacing:.1em;text-transform:uppercase;color:#555;margin:22px 0 6px}
.sl-line{margin:0 0 12px}.sl-p{display:block;font-size:1.15rem}.sl-e{display:block;font-size:.95rem}
.tw{cursor:pointer;border-radius:4px}.tw:hover,.tw:focus-visible{background:#ffe27a;outline:none}
.wp{position:fixed;left:12px;right:12px;bottom:12px;max-width:26rem;margin:0 auto;padding:12px 14px;background:#fff;color:#111;border:1px solid #0003;border-radius:14px;box-shadow:0 6px 24px #0003;z-index:20}
.wp[hidden]{display:none}.wp p{margin:0 0 4px}
.sl-line textarea{width:100%;font:inherit;padding:8px 10px;margin:4px 0;box-sizing:border-box}.tr-st{margin-left:8px;color:#555}
</style>
</head>
<body class="cp blue">
${dtop("la")}
${body}
<script src="/strings.js"></script>
${opts.sitekey ? '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=onTurnstileLoad" defer></script>\n<script src="/la-translate.js?v=208"></script>\n' : ""}<script src="/la.js?v=208"></script>
<script src="/back.js"></script>
<script src="/pwa.js"></script>
<script src="/track.js"></script>
</body></html>`;
}

function renderList(songs: SongRow[]): string {
  const item = (s: SongRow) => {
    const by = [s.singer, s.lyricist].filter(Boolean).join(" · ");
    return `<li data-q="${esc([s.title, s.title_en, s.singer, s.lyricist].filter(Boolean).join(" ").toLowerCase())}"><a href="/la/${esc(s.slug)}"><b lang="pck">${esc(s.title)}</b>${s.title_en ? `<span>${esc(s.title_en)}</span>` : ""}${by ? `<small>${esc(by)}</small>` : ""}</a></li>`;
  };
  const body = `<header class="hero"><div class="hero-nav"><a class="back" href="/" data-back><span aria-hidden="true">&larr;</span> Back</a></div><h1>La Lehkhiak</h1><p>Paite songs with English, line by line. Tap a Paite word to see what it means.</p></header>
<main class="gl">
${songs.length ? `<input class="sl-q" id="la-q" type="search" placeholder="Search songs" aria-label="Search songs" autocomplete="off"><ul class="song-list" id="la-list">${songs.map(item).join("")}</ul>` : '<p class="empty">No songs yet. Please check back soon.</p>'}
<a class="cta" href="/la/translate"><span>Help translate<small>Suggest English for a song line. Sign in to send.</small></span><span class="go" aria-hidden="true">&rarr;</span></a>
${FOOTER}
</main>`;
  return shell("La Lehkhiak", "Paite songs with their lyrics and English translations, line by line.", "/la", body);
}

function renderSong(s: SongRow, lines: { part: string; paite: string; english: string | null; status: string }[], translators: string[], others: boolean): string {
  const credit = (label: string, v: string | number | null) => (v ? `<li>${label}: ${esc(String(v))}</li>` : "");
  const parts: { part: string; lines: typeof lines }[] = [];
  for (const l of lines) { const last = parts[parts.length - 1]; if (last && last.part === l.part) last.lines.push(l); else parts.push({ part: l.part, lines: [l] }); }
  const word = (w: string) => `<span class="tw" role="button" tabindex="0">${esc(w)}</span>`;
  const lyrics = parts.map((p) => `<h2 class="sl-part">${esc(p.part)}</h2>${p.lines.map((l) => `<p class="sl-line"><span class="sl-p" lang="pck">${l.paite.split(" ").map(word).join(" ")}</span>${l.status === "approved" && l.english ? `<span class="sl-e">${esc(l.english)}</span>` : ""}</p>`).join("")}`).join("");
  const body = `<header class="hero"><div class="hero-nav"><a class="back" href="/la"><span aria-hidden="true">&larr;</span> All songs</a></div><h1 lang="pck">${esc(s.title)}</h1>${s.title_en ? `<p>${esc(s.title_en)}</p>` : ""}</header>
<main class="gl" id="la-song">
<ul class="credits" style="list-style:none;padding:0;margin:0 0 8px">${credit("Lyrics", s.lyricist)}${credit("Music", s.composer)}${credit("Sung by", s.singer)}${credit("Year", s.year)}${credit("From", s.source)}${s.link ? `<li><a href="${esc(s.link)}" target="_blank" rel="noopener noreferrer">Listen to the song</a></li>` : ""}</ul>
${lyrics}
<p class="sl-note">${translators.length || others ? `Translated by ${esc(translators.join(", "))}${translators.length && others ? " and others" : others ? "readers of Paite Daily" : ""}; checked` : "Checked"} by Paite Daily reviewers.</p>
<p class="licence">${s.open_data ? "The lyrics and translations are shared under CC BY 4.0." : `Lyrics shown with permission of ${esc(s.rights_holder)}. Not for reuse.`}</p>
<a class="cta" href="/la/translate"><span>Help translate<small>Suggest English for a song line. Sign in to send.</small></span><span class="go" aria-hidden="true">&rarr;</span></a>
${FOOTER}
</main>
<div class="wp" id="wp" role="dialog" aria-live="polite" hidden></div>`;
  return shell(s.title, `${s.title}${s.title_en ? ` (${s.title_en})` : ""}: a Paite song with English, line by line.`, `/la/${s.slug}`, body);
}

const COLS = "id, slug, title, title_en, lyricist, composer, singer, year, source, link, rights_holder, open_data";

/** The translate pages: songs still being translated, and one song's lines with English boxes. */
function renderTranslateList(songs: (SongRow & { todo: number })[]): string {
  const item = (s: SongRow & { todo: number }) => `<li><a href="/la/translate/${esc(s.slug)}"><b lang="pck">${esc(s.title)}</b>${s.title_en ? `<span>${esc(s.title_en)}</span>` : ""}<small>${s.todo} line${s.todo === 1 ? "" : "s"} still need English</small></a></li>`;
  const body = `<header class="hero"><div class="hero-nav"><a class="back" href="/la"><span aria-hidden="true">&larr;</span> All songs</a></div><h1>Help translate</h1><p>Pick a song and write what a Paite line means in English. Sign in to send, and your name goes on the contributors list.</p></header>
<main class="gl">
${songs.length ? `<ul class="song-list">${songs.map(item).join("")}</ul>` : '<p class="empty">No songs are waiting for translation right now. Please check back soon.</p>'}
${FOOTER}
</main>`;
  return shell("Help translate", "Suggest English for Paite song lines.", "/la/translate", body, { noindex: true });
}

function renderTranslateSong(s: SongRow, lines: { n: number; part: string; paite: string; english: string | null; status: string }[], sitekey: string): string {
  const parts: { part: string; lines: typeof lines }[] = [];
  for (const l of lines) { const last = parts[parts.length - 1]; if (last && last.part === l.part) last.lines.push(l); else parts.push({ part: l.part, lines: [l] }); }
  const word = (w: string) => `<span class="tw" role="button" tabindex="0">${esc(w)}</span>`;
  const row = (l: (typeof lines)[number]) => `<div class="sl-line" data-n="${l.n}"><span class="sl-p" lang="pck">${l.paite.split(" ").map(word).join(" ")}</span>${l.status === "approved" && l.english
    ? `<span class="sl-e">${esc(l.english)}</span>`
    : `<textarea rows="2" maxlength="300" aria-label="English for this line"></textarea><button type="button" class="tr-send">Send</button><span class="tr-st" role="status"></span>`}</div>`;
  const body = `<header class="hero"><div class="hero-nav"><a class="back" href="/la/translate"><span aria-hidden="true">&larr;</span> All songs</a></div><h1 lang="pck">${esc(s.title)}</h1>${s.title_en ? `<p>${esc(s.title_en)}</p>` : ""}</header>
<main class="gl" id="la-tr" data-slug="${esc(s.slug)}">
<p>Write what each Paite line means in English. Your English goes to the reviewers, and nothing shows on the site until one of them checks it. Tap a Paite word to see what it means.</p>
${parts.map((p) => `<h2 class="sl-part">${esc(p.part)}</h2>${p.lines.map(row).join("")}`).join("")}
<p><button type="button" class="tr-all" id="tr-all">Send all filled</button> <span class="tr-st" id="tr-status" role="status"></span></p>
<p class="licence">${esc(TERMS.songTranslation)}</p>
<div id="turnstile"></div>
${FOOTER}
</main>
<div class="wp" id="wp" role="dialog" aria-live="polite" hidden></div>`;
  return shell(`Translate ${s.title}`, `Suggest English for the lines of ${s.title}.`, `/la/translate/${s.slug}`, body, { noindex: true, sitekey });
}

/** GET /la, /la/<slug> and /la/translate...: null when there is no such page (the caller falls through to the 404 page). */
export async function handleSongsPublic(env: Env, pathname: string, siteKey = ""): Promise<Response | null> {
  const html = (h: string) => new Response(h, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
  if (pathname === "/la" || pathname === "/la/") {
    const { results } = await env.DB.prepare(`SELECT ${COLS} FROM songs WHERE status = 'published' ORDER BY title COLLATE NOCASE`).all<SongRow>();
    return html(renderList(results));
  }
  if (pathname === "/la/translate" || pathname === "/la/translate/") {
    const { results } = await env.DB.prepare(`SELECT ${COLS.replace(/(\w+)/g, "s.$1")}, COALESCE(SUM(l.status <> 'approved'), 0) AS todo FROM songs s LEFT JOIN song_lines l ON l.song_id = s.id WHERE s.status = 'translating' GROUP BY s.id ORDER BY s.title COLLATE NOCASE`).all<SongRow & { todo: number }>();
    return html(renderTranslateList(results));
  }
  const t = /^\/la\/translate\/([a-z0-9-]{1,80})$/.exec(pathname);
  if (t) {
    const s = await env.DB.prepare(`SELECT ${COLS} FROM songs WHERE slug = ?1 AND status = 'translating'`).bind(t[1]).first<SongRow>();
    if (!s) return null;
    const { results } = await env.DB.prepare("SELECT n, part, paite, english, status FROM song_lines WHERE song_id = ?1 ORDER BY n").bind(s.id).all<{ n: number; part: string; paite: string; english: string | null; status: string }>();
    return html(renderTranslateSong(s, results, siteKey));
  }
  const m = /^\/la\/([a-z0-9-]{1,80})$/.exec(pathname);
  if (!m) return null;
  const s = await env.DB.prepare(`SELECT ${COLS} FROM songs WHERE slug = ?1 AND status = 'published'`).bind(m[1]).first<SongRow>();
  if (!s) return null;
  const { results } = await env.DB.prepare("SELECT l.part, l.paite, l.english, l.status, COALESCE(wr.name, l.translator_name) AS translator FROM song_lines l LEFT JOIN writers wr ON wr.id = l.translator_id WHERE l.song_id = ?1 ORDER BY l.n").bind(s.id).all<{ part: string; paite: string; english: string | null; status: string; translator: string | null }>();
  const done = results.filter((l) => l.status === "approved" && l.translator !== null);
  const names = [...new Set(done.filter((l) => l.translator).map((l) => l.translator!))];
  return html(renderSong(s, results, names, done.some((l) => !l.translator)));
}

/** Slugs of the published songs, for the sitemap. */
export async function publishedSongPaths(env: Env): Promise<string[]> {
  return (await env.DB.prepare("SELECT slug FROM songs WHERE status = 'published' ORDER BY id").all<{ slug: string }>()).results.map((r) => `/la/${r.slug}`);
}
