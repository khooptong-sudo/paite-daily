import { enterableEvent, runningEvents } from "./events";
import { isOwner, reviewerName } from "./access";
import { mail, owners } from "./apply";
import { CC_BY, EVIDENCE_LABEL, recordConsent, TERMS, withdrawConsent } from "./consent";
import { esc } from "./contributors";
import { FOOTER } from "./footer";
import { addChunks, addSource, chunkText, getSource, withdrawSource, type Kind } from "./kb";
import { plainMarks, renderMarks } from "./marks";
import { hideContacts } from "./privacy";
import { findWriter, removeAvatar } from "./writer";
import { decryptWith } from "./seal";
import { cleanText, isId } from "./text";
import { json, type Deps, type Env } from "./types";
import { dtop } from "./dtop";
import { placeOf, visitorCode } from "./visitors";
import { istDay } from "./wordofday";

/**
 * Laikung Pa'n: pieces by community writers. Writer routes (/write/api/...) get a signed-in writer from
 * writer.ts; reviewer routes (/review/api/writings/...) are called from review.ts after its own checks;
 * the public pages and the read and comment endpoints need no sign-in. See plans/writings.md.
 */
export type Writer = { id: number; email: string | null; name: string; slug: string; bio: string | null; honorific: string | null; verified: boolean; avatarKey: string | null };
const KINDS = ["article", "poem", "story", "note"] as const;
const LANGS = ["pck", "en", "mixed"] as const;
const PHONE_INFO = "writing_comments.phone";
const HOUR = 3_600_000, DAY = 24 * HOUR;
const PAGE = 20;
const SITE = "https://paite.lamkalabs.com";

// ---- small shared helpers (writer.ts uses the first three) ----
export async function limited(env: Env, key: string, max: number, windowMs: number, now: number): Promise<boolean> {
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM writer_attempts WHERE key = ?1 AND at > ?2").bind(key, now - windowMs).first<{ n: number }>();
  return (r?.n ?? 0) >= max;
}
export async function note(env: Env, keys: string[], now: number): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM writer_attempts WHERE at <= ?1").bind(now - DAY),
    ...keys.map((k) => env.DB.prepare("INSERT INTO writer_attempts (key, at) VALUES (?1, ?2)").bind(k, now)),
  ]);
}
export function slugify(s: string, fallback: string): string {
  const t = s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "");
  return t || fallback;
}
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
function readBody(v: unknown): string | null {
  if (typeof v !== "string" || CONTROL.test(v)) return null;
  const t = v.normalize("NFC").replace(/\r\n?/g, "\n").trim();
  return t.length >= 1 && t.length <= 100_000 ? t : null;
}
/** A comment: keeps line breaks, rejects control characters, turns 3 or more newlines into one blank line. 1..1000 characters. */
function commentBody(v: unknown): string | null {
  if (typeof v !== "string" || CONTROL.test(v)) return null;
  const t = v.normalize("NFC").replace(/\r\n?/g, "\n").trim().replace(/\n{3,}/g, "\n\n");
  return t.length >= 1 && t.length <= 1000 ? t : null;
}
const MSG: Record<string, string> = {
  bad_request: "Please check what you wrote and try again.", not_found: "That was not found.", in_review: "This piece is in review and cannot be changed now.",
  verify_email: "Please confirm your email address first. Use the link we emailed you.", agree_required: "Please agree to the CC BY 4.0 licence first.", evidence_required: `Please answer "${EVIDENCE_LABEL}"`,
  nothing_to_submit: "There is no edit waiting to send.", bad_state: "That cannot be done in the piece's current state.", only_drafts: "Only drafts can be deleted.",
  turnstile_failed: "The human check failed. Please try again.", sign_in: "Please sign in to comment.", blocked: "This account cannot be used.", cross_site: "Cross-site request refused.", not_pending: "Nobody is waiting on that piece.", source_failed: "The text could not be added to the wiki.",
};
const fail = (error: string, status = 400) => json({ error, message: MSG[error] ?? "Something went wrong." }, status);

type Piece = {
  id: number; writer_id: number; kind: string; title: string; body: string; lang: string; status: string; slug: string | null;
  agreed_at: number | null; pending_title: string | null; pending_body: string | null; edit_submitted_at: number | null;
  review_note: string | null; reviewed_by: string | null; kb_source_id: number | null; campaign_id: number | null; created_at: number; updated_at: number; published_at: number | null;
};
const own = (env: Env, id: unknown, writerId: number) =>
  isId(id) ? env.DB.prepare("SELECT * FROM writings WHERE id = ?1 AND writer_id = ?2").bind(id, writerId).first<Piece>() : Promise.resolve(null);

// ---- the writer's own pieces ----
export async function handleWriterPieces(env: Env, deps: Deps, w: Writer, method: string, sub: string, q: URLSearchParams, b: Record<string, unknown>): Promise<Response | null> {
  const now = deps.now();
  if (sub === "/pieces" && method === "GET") {
    const { results } = await env.DB.prepare(
      `SELECT id, kind, title, status, slug, updated_at, published_at, pending_title IS NOT NULL AS pend, edit_submitted_at IS NOT NULL AS queued,
        (SELECT COALESCE(SUM(n), 0) FROM writing_reads r WHERE r.writing_id = writings.id) AS reads,
        (SELECT COUNT(*) FROM writing_comments c WHERE c.writing_id = writings.id AND c.deleted_at IS NULL) AS comments
       FROM writings WHERE writer_id = ?1 ORDER BY updated_at DESC, id DESC`).bind(w.id).all<Record<string, unknown>>();
    return json({ pieces: results.map((r) => ({ id: r.id, kind: r.kind, title: r.title, status: r.status, slug: r.slug, updatedAt: r.updated_at, publishedAt: r.published_at, hasPendingEdit: r.pend === 1, editSubmitted: r.queued === 1, reads: r.reads, comments: r.comments })) });
  }
  if (sub === "/events" && method === "GET") return json({ events: await runningEvents(env, now, "writing") });
  if (sub === "/piece" && method === "GET") {
    const p = await own(env, Number(q.get("id")), w.id);
    if (!p) return fail("not_found", 404);
    return json({ piece: { id: p.id, kind: p.kind, lang: p.lang, status: p.status, slug: p.slug, campaignId: p.campaign_id, title: p.pending_title ?? p.title, body: p.pending_body ?? p.body, hasPendingEdit: p.pending_title !== null, editSubmitted: p.edit_submitted_at !== null, reviewNote: p.review_note, agreedAt: p.agreed_at, updatedAt: p.updated_at, publishedAt: p.published_at } });
  }
  if (sub === "/piece/save" && method === "POST") {
    const title = cleanText(b.title, 160), body = readBody(b.body);
    if (!title || !body || !KINDS.includes(b.kind as never) || !LANGS.includes(b.lang as never)) return fail("bad_request");
    // campaignId: a running writing event to enter (set), null to leave it, absent to keep as is. Only drafts change.
    const cid = b.campaignId === undefined ? undefined : b.campaignId === null ? null : Number.isInteger(b.campaignId) && (await enterableEvent(env, b.campaignId as number, now)) ? (b.campaignId as number) : false;
    if (cid === false) return fail("bad_request");
    if (b.id === undefined || b.id === null) {
      const r = await env.DB.prepare("INSERT INTO writings (writer_id, kind, title, body, lang, status, created_at, updated_at, campaign_id) VALUES (?1, ?2, ?3, ?4, ?5, 'draft', ?6, ?6, ?7) RETURNING id")
        .bind(w.id, b.kind, title, body, b.lang, now, cid ?? null).first<{ id: number }>();
      return json({ id: r!.id });
    }
    const p = await own(env, b.id, w.id);
    if (!p) return fail("not_found", 404);
    if (p.status === "pending") return fail("in_review", 409);
    if (p.status === "published") {
      // An edit of a published piece waits for review; the public text does not change until then (kind and language stay as published).
      const same = title === p.title && body === p.body;
      await env.DB.prepare("UPDATE writings SET pending_title = ?2, pending_body = ?3, edit_submitted_at = CASE WHEN ?4 THEN NULL ELSE edit_submitted_at END, updated_at = ?5 WHERE id = ?1")
        .bind(p.id, same ? null : title, same ? null : body, same ? 1 : 0, now).run();
      return json({ id: p.id });
    }
    await env.DB.prepare("UPDATE writings SET kind = ?2, title = ?3, body = ?4, lang = ?5, status = 'draft', updated_at = ?6, campaign_id = CASE WHEN ?7 THEN ?8 ELSE campaign_id END WHERE id = ?1").bind(p.id, b.kind, title, body, b.lang, now, cid === undefined ? 0 : 1, cid ?? null).run();
    return json({ id: p.id });
  }
  if (sub === "/piece/submit" && method === "POST") {
    const p = await own(env, b.id, w.id);
    if (!p) return fail("not_found", 404);
    if (!w.verified) return fail("verify_email", 403);
    if (b.agree !== true) return fail("agree_required");
    if (p.status === "pending") return fail("in_review", 409);
    const agreed = recordConsent(env, { kind: "writing", itemId: p.id, who: "writer:" + w.id, whoName: w.name, licence: CC_BY, terms: TERMS.writing, method: "checkbox", at: now });
    if (p.status === "published") {
      if (p.pending_title === null) return fail("nothing_to_submit", 409);
      await env.DB.batch([env.DB.prepare("UPDATE writings SET edit_submitted_at = ?2, agreed_at = ?2, updated_at = ?2 WHERE id = ?1").bind(p.id, now), agreed]);
    } else {
      await env.DB.batch([env.DB.prepare("UPDATE writings SET status = 'pending', agreed_at = ?2, updated_at = ?2 WHERE id = ?1").bind(p.id, now), agreed]);
    }
    return json({ ok: true });
  }
  if (sub === "/piece/withdraw" && method === "POST") {
    const p = await own(env, b.id, w.id);
    if (!p) return fail("not_found", 404);
    if (p.status !== "published" && p.status !== "pending") return fail("bad_state", 409);
    if (p.kb_source_id) await withdrawSource(env, p.kb_source_id, { email: "writer:" + (w.email ?? w.id) }, "Withdrawn by the writer", now);
    await env.DB.batch([
      env.DB.prepare("UPDATE writings SET status = 'withdrawn', pending_title = NULL, pending_body = NULL, edit_submitted_at = NULL, kb_source_id = NULL, updated_at = ?2 WHERE id = ?1").bind(p.id, now),
      withdrawConsent(env, "writing", p.id, "Withdrawn by the writer", now),
    ]);
    return json({ ok: true });
  }
  if (sub === "/piece/delete" && method === "POST") {
    const p = await own(env, b.id, w.id);
    if (!p) return fail("not_found", 404);
    if (p.status !== "draft" || p.published_at !== null) return fail("only_drafts", 409);
    await env.DB.batch([env.DB.prepare("DELETE FROM writings WHERE id = ?1").bind(p.id), withdrawConsent(env, "writing", p.id, "Draft deleted by the writer", now)]);
    return json({ ok: true });
  }
  if (sub === "/stats" && method === "GET") {
    const p = await own(env, Number(q.get("id")), w.id);
    if (!p) return fail("not_found", 404);
    const total = await env.DB.prepare("SELECT COALESCE(SUM(n), 0) AS n FROM writing_reads WHERE writing_id = ?1").bind(p.id).first<{ n: number }>();
    const days = await env.DB.prepare("SELECT day, SUM(n) AS n FROM writing_reads WHERE writing_id = ?1 AND day >= ?2 GROUP BY day ORDER BY day").bind(p.id, istDay(now - 29 * DAY)).all<{ day: string; n: number }>();
    const places = await env.DB.prepare("SELECT country, region, city, SUM(n) AS n FROM writing_reads WHERE writing_id = ?1 GROUP BY country, region, city ORDER BY n DESC LIMIT 20").bind(p.id).all<{ country: string; region: string; city: string; n: number }>();
    return json({ reads: total?.n ?? 0, days: days.results, places: places.results.map((r) => ({ country: r.country || null, region: r.region || null, city: r.city || null, n: r.n })) });
  }
  if (sub === "/comments" && method === "GET") {
    const p = await own(env, Number(q.get("id")), w.id);
    if (!p) return fail("not_found", 404);
    const { results } = await env.DB.prepare("SELECT id, name, body, created_at FROM writing_comments WHERE writing_id = ?1 AND deleted_at IS NULL ORDER BY created_at, id").bind(p.id).all<{ id: number; name: string; body: string; created_at: number }>();
    return json({ comments: results.map((c) => ({ id: c.id, name: c.name, body: c.body, createdAt: c.created_at })) });
  }
  if (sub === "/comment/delete" && method === "POST") {
    if (!isId(b.id)) return fail("bad_request");
    const r = await env.DB.prepare("UPDATE writing_comments SET deleted_at = ?3, deleted_by = ?4 WHERE id = ?1 AND deleted_at IS NULL AND writing_id IN (SELECT id FROM writings WHERE writer_id = ?2)").bind(b.id, w.id, now, "writer:" + (w.email ?? w.id)).run();
    return r.meta.changes ? json({ ok: true }) : fail("not_found", 404);
  }
  return null;
}

// ---- reviewers ----
type Old = { title: string; body: string; kind: string; lang: string };
/** One line in the reviewer log (writing_log). `old` is the piece before an edit or restore, so it can be put back. */
async function logAction(env: Env, email: string, now: number, a: { action: string; summary: string; writingId?: number | null; writerId?: number | null; commentId?: number | null; old?: Old }): Promise<void> {
  await env.DB.prepare("INSERT INTO writing_log (writing_id, writer_id, comment_id, reviewer_email, reviewer_name, action, summary, old_title, old_body, old_kind, old_lang, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)")
    .bind(a.writingId ?? null, a.writerId ?? null, a.commentId ?? null, email, (await reviewerName(env, email)) ?? email, a.action, a.summary, a.old?.title ?? null, a.old?.body ?? null, a.old?.kind ?? null, a.old?.lang ?? null, now).run();
}
/** Characters added and removed between two texts (common start and end ignored). */
function delta(a: string, b: string): string {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  let j = 0;
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  return `+${b.length - i - j}/\u2212${a.length - i - j} characters`;
}
/** What changed between two versions of a piece, e.g. "title, body (+42/\u22123 characters), kind poem \u2192 article". Empty when nothing changed. */
function changes(o: Old, n: Old): string {
  const out: string[] = [];
  if (o.title !== n.title) out.push("title");
  if (o.body !== n.body) out.push(`body (${delta(o.body, n.body)})`);
  if (o.kind !== n.kind) out.push(`kind ${o.kind} \u2192 ${n.kind}`);
  if (o.lang !== n.lang) out.push(`language ${o.lang} \u2192 ${n.lang}`);
  return out.join(", ");
}
/**
 * Adds the piece's text to the wiki as an approved source and withdraws the previous one. Returns the new
 * source id, or null when the text could not be stored. Only for sources made by this feature.
 */
async function publishSource(env: Env, p: { kb_source_id: number | null }, slug: string, o: { title: string; body: string; kind: string; lang: string; writer: string }, email: string, now: number): Promise<number | null> {
  const sid = await addSource(env, { kind: wikiKind(o.kind), title: cleanText(plainMarks(o.title), 300) ?? "Untitled", author: o.writer, year: String(new Date(now).getUTCFullYear()), url: `/writings/${slug}`, language: o.lang as "pck" | "en" | "mixed", rights: "open", rightsNote: "CC BY 4.0, shared by the writer on Paite Daily" }, email, now);
  const added = await addChunks(env, sid, chunkText(o.body).map((t) => ({ text: t })));
  if ("error" in added) { await withdrawSource(env, sid, { email }, "could not store text", now); return null; }
  await env.WIKI.prepare("UPDATE kb_sources SET status = 'approved', decided_by = ?2, decided_at = ?3, updated_at = ?3 WHERE id = ?1").bind(sid, email, now).run();
  if (p.kb_source_id) await withdrawSource(env, p.kb_source_id, { email }, "Replaced by a newer version", now);
  return sid;
}
/** Saves a reviewer's change to a published piece at once; refreshes the wiki source only when it is one made by the approval (url /writings/<slug>). */
async function applyEdit(env: Env, p: Piece, n: Old, email: string, now: number): Promise<boolean> {
  const writer = (await env.DB.prepare("SELECT name FROM writers WHERE id = ?1").bind(p.writer_id).first<{ name: string }>())!;
  let sid = p.kb_source_id;
  if (sid) {
    const src = await env.WIKI.prepare("SELECT url FROM kb_sources WHERE id = ?1").bind(sid).first<{ url: string | null }>();
    if (src?.url === `/writings/${p.slug}`) {
      sid = await publishSource(env, p, p.slug!, { ...n, writer: writer.name }, email, now);
      if (sid === null) return false;
    }
  }
  await env.DB.prepare("UPDATE writings SET title = ?2, body = ?3, kind = ?4, lang = ?5, kb_source_id = ?6, updated_at = ?7 WHERE id = ?1").bind(p.id, n.title, n.body, n.kind, n.lang, sid, now).run();
  return true;
}
const queued = "(status = 'pending' OR (status = 'published' AND edit_submitted_at IS NOT NULL))";
const wikiKind = (k: string): Exclude<Kind, "site"> => (k === "article" ? "article" : "other");

// ---- Publishing an approved wiki source as a Laikung Pa'n piece (the owner only) ----
// Articles sent to the owner by their authors arrive as wiki sources (Rights: Permission). This puts
// one on Laikung Pa'n under its author's name: an existing writer, or a new author profile that nobody
// can sign in to (email at authors.invalid, no password). The piece keeps licence 'permission' and is
// linked to its source (kb_source_id), so no second wiki source is made.
const AUTHOR_DOMAIN = "@authors.invalid";
async function uniqueWriterSlug(env: Env, name: string): Promise<string> {
  const base = slugify(name, "author");
  for (let n = 1; n < 500; n++) {
    const slug = n === 1 ? base : `${base}-${n}`;
    if (!(await env.DB.prepare("SELECT 1 AS x FROM writers WHERE slug = ?1").bind(slug).first())) return slug;
  }
  return `${base}-${Date.now()}`;
}
async function publishFromSource(env: Env, email: string, method: string, sub: string, q: URLSearchParams, b: Record<string, unknown>, now: number): Promise<Response | null> {
  if (sub === "/authors" && method === "GET") {
    const { results } = await env.DB.prepare(
      `SELECT r.id, r.name, r.honorific, r.slug, (r.email LIKE '%' || ?1) AS profile,
         (SELECT COUNT(*) FROM writings w WHERE w.writer_id = r.id AND w.status = 'published') AS pieces
       FROM writers r WHERE r.blocked_at IS NULL ORDER BY r.name COLLATE NOCASE`).bind(AUTHOR_DOMAIN).all<{ id: number; name: string; honorific: string | null; slug: string; profile: number; pieces: number }>();
    return json({ authors: results.map((r) => ({ ...r, profile: !!r.profile })), owner: isOwner(env, email) });
  }
  if (sub === "/from-source" && method === "GET") {
    const id = Number(q.get("id"));
    if (!isId(id)) return fail("bad_request");
    const src = await getSource(env, id);
    if (!src || src.status !== "approved") return fail("not_approved", 409);
    const done = await env.DB.prepare("SELECT slug FROM writings WHERE kb_source_id = ?1 AND status = 'published' ORDER BY id DESC LIMIT 1").bind(id).first<{ slug: string }>();
    const body = src.chunks.slice().sort((a, c) => a.ordinal - c.ordinal).map((c) => c.text.trim()).filter(Boolean).join("\n\n");
    return json({ source: { id, title: src.title, author: src.author, language: src.language, rights: src.rights }, body, published: done ? done.slug : null, owner: isOwner(env, email) });
  }
  if (sub === "/from-source" && method === "POST") {
    if (!isOwner(env, email)) return fail("owner_only", 403);
    if (!isId(b.sourceId)) return fail("bad_request");
    const src = await getSource(env, b.sourceId as number);
    if (!src || src.status !== "approved") return fail("not_approved", 409);
    const done = await env.DB.prepare("SELECT slug FROM writings WHERE kb_source_id = ?1 AND status = 'published' LIMIT 1").bind(b.sourceId).first<{ slug: string }>();
    if (done) return json({ error: "already_published", slug: done.slug }, 409);
    const title = cleanText(b.title, 160), body = readBody(b.body);
    const kind = KINDS.includes(b.kind as never) ? (b.kind as string) : null;
    const lang = ["pck", "en", "mixed"].includes(b.lang as string) ? (b.lang as string) : null;
    if (!title || !body || !kind || !lang) return fail("bad_request");
    const evidence = cleanText(b.evidence, 500);
    if (!evidence) return fail("evidence_required");
    let writerId: number;
    if (isId(b.writerId)) {
      const w = await env.DB.prepare("SELECT id FROM writers WHERE id = ?1 AND blocked_at IS NULL").bind(b.writerId).first<{ id: number }>();
      if (!w) return fail("no_writer", 404);
      writerId = w.id;
    } else {
      const name = cleanText(b.authorName, 60);
      const honorific = b.honorific === "Pu" || b.honorific === "Pi" ? b.honorific : null;
      if (!name || name.length < 2) return fail("bad_request");
      const tag = [...crypto.getRandomValues(new Uint8Array(6))].map((x) => x.toString(16).padStart(2, "0")).join("");
      const row = await env.DB.prepare("INSERT INTO writers (email, name, slug, honorific, created_at) VALUES (?1, ?2, ?3, ?4, ?5) RETURNING id")
        .bind(`author-${tag}${AUTHOR_DOMAIN}`, name, await uniqueWriterSlug(env, name), honorific, now).first<{ id: number }>();
      writerId = row!.id;
    }
    const wname = (await env.DB.prepare("SELECT name FROM writers WHERE id = ?1").bind(writerId).first<{ name: string }>())?.name ?? null;
    const [ins] = await env.DB.batch([
      env.DB.prepare("INSERT INTO writings (writer_id, kind, title, body, lang, status, licence, agreed_at, reviewed_by, kb_source_id, created_at, updated_at, published_at) VALUES (?1, ?2, ?3, ?4, ?5, 'published', 'permission', ?6, ?7, ?8, ?6, ?6, ?6) RETURNING id")
        .bind(writerId, kind, title, body, lang, now, email, b.sourceId),
      recordConsent(env, { kind: "writing", who: "reviewer:" + email, whoName: wname, licence: "permission", terms: "A reviewer published this on the author's behalf, with the author's permission.", method: "reviewer", evidence, recordedBy: email, at: now }),
    ]);
    const piece = ins.results[0] as { id: number };
    const slug = `${slugify(plainMarks(title), "piece")}-${piece!.id}`;
    await env.DB.prepare("UPDATE writings SET slug = ?2 WHERE id = ?1").bind(piece!.id, slug).run();
    await logAction(env, email, now, { action: "approve", writingId: piece!.id, writerId, summary: `Published "${plainMarks(title).replace(/\s+/g, " ")}" from wiki source ${b.sourceId}` });
    return json({ id: piece!.id, slug });
  }
  return null;
}

export async function handleWritingsReview(env: Env, deps: Deps, email: string, method: string, sub: string, q: URLSearchParams, b: Record<string, unknown>, ctx?: ExecutionContext): Promise<Response | null> {
  const now = deps.now();
  const fromSource = await publishFromSource(env, email, method, sub, q, b, now);
  if (fromSource) return fromSource;
  if (sub === "/queue" && method === "GET") {
    const { results } = await env.DB.prepare(
      `SELECT w.id, w.kind, w.title, w.body, w.lang, w.status, w.pending_title, w.pending_body, w.edit_submitted_at, w.updated_at, w.agreed_at, r.name AS wname, r.email AS wemail, r.id AS wid, (SELECT c.title FROM campaigns c WHERE c.id = w.campaign_id) AS event
       FROM writings w JOIN writers r ON r.id = w.writer_id WHERE ${queued.replace(/status/g, "w.status").replace(/edit_submitted_at/g, "w.edit_submitted_at")} ORDER BY COALESCE(w.edit_submitted_at, w.agreed_at, w.updated_at), w.id`).all<Record<string, unknown>>();
    return json({ queue: results.map((r) => {
      const edit = r.status === "published";
      // `kind` is the piece's kind (article, poem, ...); `change` says whether this is a new piece or an edit of a published one.
      return { id: r.id, kind: r.kind, change: edit ? "edit" : "new", title: edit ? r.pending_title : r.title, body: edit ? r.pending_body : r.body, oldTitle: edit ? r.title : null, oldBody: edit ? r.body : null, lang: r.lang, event: r.event ?? null, writer: { id: r.wid, name: r.wname, email: r.wemail }, submittedAt: r.edit_submitted_at ?? r.agreed_at ?? r.updated_at };
    }) });
  }
  if (sub === "/decide" && method === "POST") {
    if (!isId(b.id) || (b.decision !== "approve" && b.decision !== "reject")) return fail("bad_request");
    let why: string | null = null;
    if (b.note !== undefined && b.note !== null && b.note !== "") { why = cleanText(b.note, 500); if (!why) return fail("bad_request"); }
    const p = await env.DB.prepare(`SELECT * FROM writings WHERE id = ?1 AND ${queued}`).bind(b.id).first<Piece>();
    if (!p) return fail("not_pending", 409);
    const writer = (await env.DB.prepare("SELECT name, email FROM writers WHERE id = ?1").bind(p.writer_id).first<{ name: string; email: string | null }>())!;
    const edit = p.status === "published";
    const lines = (t: string) => t.replace(/\s+/g, " ");
    let text: string;
    if (b.decision === "reject") {
      await env.DB.prepare(edit
        ? "UPDATE writings SET pending_title = NULL, pending_body = NULL, edit_submitted_at = NULL, review_note = ?2, reviewed_by = ?3, updated_at = ?4 WHERE id = ?1"
        : "UPDATE writings SET status = 'rejected', review_note = ?2, reviewed_by = ?3, updated_at = ?4 WHERE id = ?1").bind(p.id, why, email, now).run();
      await logAction(env, email, now, { action: "reject", writingId: p.id, writerId: p.writer_id, summary: `Rejected ${edit ? "an edit of " : ""}"${lines(p.pending_title ?? p.title)}"${why ? `. Note: ${why}` : ""}` });
      text = `Your ${edit ? "edit of " : ""}piece "${lines(p.pending_title ?? p.title)}" was not published this time.${why ? `\n\nReviewer's note: ${why}` : ""}\n\nYou can change it and send it again at ${SITE}/write/\n`;
    } else {
      const title = edit ? p.pending_title! : p.title, body = edit ? p.pending_body! : p.body;
      const slug = p.slug ?? `${slugify(plainMarks(title), "piece")}-${p.id}`;
      // The approved text becomes an approved wiki source, so Zozam AI can use it. The reviewer is the approver.
      const sid = await publishSource(env, p, slug, { title, body, kind: p.kind, lang: p.lang, writer: writer.name }, email, now);
      if (sid === null) return fail("source_failed", 500);
      await env.DB.prepare("UPDATE writings SET status = 'published', title = ?2, body = ?3, slug = ?4, published_at = COALESCE(published_at, ?5), pending_title = NULL, pending_body = NULL, edit_submitted_at = NULL, review_note = ?6, reviewed_by = ?7, kb_source_id = ?8, updated_at = ?5 WHERE id = ?1")
        .bind(p.id, title, body, slug, now, why, email, sid).run();
      await logAction(env, email, now, { action: "approve", writingId: p.id, writerId: p.writer_id, summary: `Approved ${edit ? "an edit of " : ""}"${lines(title)}"${why ? `. Note: ${why}` : ""}` });
      text = `Your ${edit ? "edit of " : ""}piece "${lines(title)}" is now published: ${SITE}/writings/${slug}${why ? `\n\nReviewer's note: ${why}` : ""}\n\nThank you for writing for Paite Daily.\n`;
    }
    if (writer.email) {
      const sent = mail(env, writer.email, `Paite Daily: your writing was ${b.decision === "approve" ? "published" : "returned"}`, text);
      if (ctx) ctx.waitUntil(sent); else await sent;
    }
    return json({ ok: true });
  }
  if (sub === "/published" && method === "GET") {
    const term = (q.get("q") ?? "").trim().slice(0, 80), like = `%${term.replace(/[\\%_]/g, "\\$&")}%`;
    const page = Math.min(Math.max(1, Math.floor(Number(q.get("page"))) || 1), 10_000);
    const { results } = await env.DB.prepare(
      `SELECT w.id, w.title, w.kind, w.lang, w.slug, w.published_at, w.updated_at, r.id AS wid, r.name AS wname FROM writings w JOIN writers r ON r.id = w.writer_id
       WHERE w.status = 'published' AND (?1 = '' OR w.title LIKE ?2 ESCAPE '\\' OR r.name LIKE ?2 ESCAPE '\\') ORDER BY w.published_at DESC, w.id DESC LIMIT 31 OFFSET ?3`).bind(term, like, (page - 1) * 30).all<Record<string, unknown>>();
    return json({ more: results.length > 30, pieces: results.slice(0, 30).map((r) => ({ id: r.id, title: r.title, kind: r.kind, lang: r.lang, slug: r.slug, writer: { id: r.wid, name: r.wname }, publishedAt: r.published_at, updatedAt: r.updated_at })) });
  }
  if (sub === "/piece" && method === "GET") {
    const p = await env.DB.prepare("SELECT w.id, w.title, w.body, w.kind, w.lang, w.slug, w.status, r.id AS wid, r.name AS wname FROM writings w JOIN writers r ON r.id = w.writer_id WHERE w.id = ?1").bind(Number(q.get("id"))).first<Record<string, unknown>>();
    return p ? json({ piece: { id: p.id, title: p.title, body: p.body, kind: p.kind, lang: p.lang, slug: p.slug, status: p.status, writer: { id: p.wid, name: p.wname } } }) : fail("not_found", 404);
  }
  if (sub === "/edit" && method === "POST") {
    const title = cleanText(b.title, 160), body = readBody(b.body);
    let note: string | null = null;
    if (b.note !== undefined && b.note !== null && b.note !== "") { note = cleanText(b.note, 300); if (!note) return fail("bad_request"); }
    if (!isId(b.id) || !title || !body || !KINDS.includes(b.kind as never) || !LANGS.includes(b.lang as never)) return fail("bad_request");
    const p = await env.DB.prepare("SELECT * FROM writings WHERE id = ?1").bind(b.id).first<Piece>();
    if (!p) return fail("not_found", 404);
    if (p.status !== "published") return fail("bad_state", 409);
    const old: Old = { title: p.title, body: p.body, kind: p.kind, lang: p.lang }, next: Old = { title, body, kind: b.kind as string, lang: b.lang as string };
    const what = changes(old, next);
    if (!what) return fail("bad_request");
    if (!(await applyEdit(env, p, next, email, now))) return fail("source_failed", 500);
    await logAction(env, email, now, { action: "edit", writingId: p.id, writerId: p.writer_id, old, summary: `Edited ${what}.${note ? ` Note: ${note}` : ""}` });
    const writer = (await env.DB.prepare("SELECT email FROM writers WHERE id = ?1").bind(p.writer_id).first<{ email: string | null }>())!;
    // Placeholder authors (no real mailbox) have an address ending in .invalid; accounts with no email get nothing either.
    if (writer.email && !writer.email.endsWith(".invalid")) {
      const sent = mail(env, writer.email, "Paite Daily: a reviewer edited your piece", `A reviewer edited your piece "${plainMarks(title).replace(/\s+/g, " ")}".\n\nSee it here: ${SITE}/writings/${p.slug}${note ? `\n\nReviewer's note: ${note}` : ""}\n`);
      if (ctx) ctx.waitUntil(sent); else await sent;
    }
    return json({ ok: true });
  }
  if (sub === "/log" && method === "GET") {
    const { results } = await env.DB.prepare("SELECT id, action, summary, reviewer_name, created_at, old_body IS NOT NULL AS can FROM writing_log WHERE writing_id = ?1 ORDER BY created_at DESC, id DESC LIMIT 200").bind(Number(q.get("id"))).all<Record<string, unknown>>();
    return json({ log: results.map((r) => ({ id: r.id, action: r.action, summary: r.summary, reviewer: r.reviewer_name, createdAt: r.created_at, canRestore: r.can === 1 })) });
  }
  if (sub === "/restore" && method === "POST") {
    if (!isId(b.logId)) return fail("bad_request");
    const l = await env.DB.prepare("SELECT writing_id, old_title, old_body, old_kind, old_lang, created_at FROM writing_log WHERE id = ?1 AND old_body IS NOT NULL AND writing_id IS NOT NULL").bind(b.logId).first<{ writing_id: number; old_title: string; old_body: string; old_kind: string; old_lang: string; created_at: number }>();
    if (!l) return fail("not_found", 404);
    const p = await env.DB.prepare("SELECT * FROM writings WHERE id = ?1").bind(l.writing_id).first<Piece>();
    if (!p) return fail("not_found", 404);
    if (p.status !== "published") return fail("bad_state", 409);
    const old: Old = { title: p.title, body: p.body, kind: p.kind, lang: p.lang }, back: Old = { title: l.old_title, body: l.old_body, kind: l.old_kind, lang: l.old_lang };
    const what = changes(old, back);
    if (!what) return fail("bad_request");
    if (!(await applyEdit(env, p, back, email, now))) return fail("source_failed", 500);
    await logAction(env, email, now, { action: "restore", writingId: p.id, writerId: p.writer_id, old, summary: `Restored the version from before the change of ${new Date(l.created_at).toISOString().slice(0, 16).replace("T", " ")} UTC: ${what}.` });
    // Tell the writer, as for a reviewer's edit (placeholder authors with a .invalid address get nothing).
    const writer = await env.DB.prepare("SELECT email FROM writers WHERE id = ?1").bind(p.writer_id).first<{ email: string | null }>();
    if (writer?.email && !writer.email.endsWith(".invalid")) {
      const sent = mail(env, writer.email, "Paite Daily: an earlier version of your piece is back", `A reviewer put back an earlier version of your piece "${plainMarks(back.title).replace(/\s+/g, " ")}".\n\nSee it here: ${SITE}/writings/${p.slug}\n`);
      if (ctx) ctx.waitUntil(sent); else await sent;
    }
    return json({ ok: true });
  }
  if (sub === "/comments" && method === "GET") {
    const limit = Math.min(Math.max(1, Math.floor(Number(q.get("limit"))) || 100), 500);
    // Reported comments first (most reports first), then newest. writerId is the commenter's account (null on old rows).
    const { results } = await env.DB.prepare(
      `SELECT c.id, c.name, c.phone_cipher, c.phone_iv, c.body, c.created_at, c.writer_id AS writerId, a.email AS email,
        (SELECT COUNT(*) FROM writing_comment_reports x WHERE x.comment_id = c.id) AS reports, w.id AS wid, w.title, w.slug
       FROM writing_comments c JOIN writings w ON w.id = c.writing_id LEFT JOIN writers a ON a.id = c.writer_id
       WHERE c.deleted_at IS NULL ORDER BY reports DESC, c.created_at DESC, c.id DESC LIMIT ?1`).bind(limit).all<Record<string, unknown>>();
    const comments = await Promise.all(results.map(async (c) => ({
      id: c.id, name: c.name, body: c.body, createdAt: c.created_at, email: c.email ?? null, reports: c.reports, writerId: c.writerId ?? null,
      phone: c.phone_cipher ? await decryptWith(env, PHONE_INFO, c.phone_cipher as string, c.phone_iv as string).catch(() => null) : null,
      writingId: c.wid, title: c.title, slug: c.slug,
    })));
    return json({ comments });
  }
  if (sub === "/comment/delete" && method === "POST") {
    if (!isId(b.id)) return fail("bad_request");
    const c = await env.DB.prepare("SELECT writing_id, writer_id, name, body FROM writing_comments WHERE id = ?1 AND deleted_at IS NULL").bind(b.id).first<{ writing_id: number; writer_id: number | null; name: string; body: string }>();
    if (!c) return fail("not_found", 404);
    await env.DB.prepare("UPDATE writing_comments SET deleted_at = ?2, deleted_by = ?3 WHERE id = ?1").bind(b.id, now, email).run();
    await logAction(env, email, now, { action: "comment_delete", writingId: c.writing_id, writerId: c.writer_id, commentId: b.id, summary: `Deleted a comment by ${c.name}: ${c.body.replace(/\s+/g, " ").slice(0, 80)}` });
    return json({ ok: true });
  }
  if (sub === "/avatar/delete" && method === "POST") {
    if (!isId(b.writerId)) return fail("bad_request");
    if (!(await removeAvatar(env, b.writerId, "Removed by a reviewer", now))) return fail("not_found", 404);
    await logAction(env, email, now, { action: "avatar_remove", writerId: b.writerId, summary: "Removed the profile picture" });
    return json({ ok: true });
  }
  if (sub === "/block" && method === "POST") {
    if (!isId(b.writerId) || typeof b.blocked !== "boolean") return fail("bad_request");
    const r = await env.DB.prepare("UPDATE writers SET blocked_at = ?2 WHERE id = ?1").bind(b.writerId, b.blocked ? now : null).run();
    if (!r.meta.changes) return fail("not_found", 404);
    if (b.blocked) await env.DB.prepare("DELETE FROM writer_sessions WHERE writer_id = ?1").bind(b.writerId).run();
    await logAction(env, email, now, { action: b.blocked ? "block" : "unblock", writerId: b.writerId, summary: b.blocked ? "Blocked the writer" : "Unblocked the writer" });
    return json({ ok: true });
  }
  return null;
}

// ---- public endpoints: /api/writings/read and /api/writings/comment ----
const BOT = /bot|crawl|spider|slurp|facebookexternalhit|preview|headless|python|curl|wget|httpclient|monitor/i;

export async function handleWritingsPublic(req: Request, env: Env, deps: Deps, pathname: string): Promise<Response> {
  if (req.method === "GET" && pathname === "/api/writings/latest") return await latest(env);
  if (req.method !== "POST") return fail("not_found", 404);
  const from = req.headers.get("Origin"), origin = new URL(req.url).origin;
  if (from !== null && from !== origin) return fail("cross_site", 403);
  const now = deps.now();
  let b: Record<string, unknown> = {};
  try { const j = await req.json(); if (j && typeof j === "object" && !Array.isArray(j)) b = j as Record<string, unknown>; } catch {}
  const piece = typeof b.slug === "string" && b.slug.length <= 200
    ? await env.DB.prepare("SELECT id FROM writings WHERE slug = ?1 AND status = 'published'").bind(b.slug).first<{ id: number }>() : null;
  const ip = req.headers.get("CF-Connecting-IP") ?? "unknown";

  if (pathname === "/api/writings/read") {
    if (req.headers.get("DNT") === "1" || req.headers.get("Sec-GPC") === "1") return new Response(null, { status: 204 });
    const ua = req.headers.get("User-Agent") ?? "";
    if (!ua || BOT.test(ua)) return new Response(null, { status: 204 });
    if (!piece) return fail("not_found", 404);
    const day = istDay(now);
    const code = await visitorCode(env, ip, ua, now);
    const fresh = await env.DB.prepare("INSERT OR IGNORE INTO writing_read_seen (writing_id, day, code) VALUES (?1, ?2, ?3)").bind(piece.id, day, code).run();
    if (fresh.meta.changes) {
      const p = placeOf(req);
      await env.DB.batch([
        env.DB.prepare("INSERT INTO writing_reads (writing_id, day, country, region, city, n) VALUES (?1, ?2, ?3, ?4, ?5, 1) ON CONFLICT (writing_id, day, country, region, city) DO UPDATE SET n = n + 1")
          .bind(piece.id, day, p.country ?? "", p.region ?? "", p.city ?? ""),
        env.DB.prepare("DELETE FROM writing_read_seen WHERE day < ?1").bind(istDay(now - 2 * DAY)),
      ]);
    }
    return json({ ok: true });
  }

  // /api/writings/comment and /api/writings/comment/report: a signed-in writer account with a confirmed email.
  const w = await findWriter(req, env, now);
  if (!w) return fail("sign_in", 401);
  if (w.blocked) return fail("blocked", 403);
  if (!w.verified) return fail("verify_email", 403);

  if (pathname === "/api/writings/comment/report") {
    const c = isId(b.id) ? await env.DB.prepare("SELECT c.id, c.name, c.body, p.title, p.slug FROM writing_comments c JOIN writings p ON p.id = c.writing_id WHERE c.id = ?1 AND c.deleted_at IS NULL AND p.status = 'published'").bind(b.id).first<{ id: number; name: string; body: string; title: string; slug: string }>() : null;
    if (!c) return fail("not_found", 404);
    // A cap per account, so one account cannot flood the owners' inbox by reporting comment after comment.
    if (await limited(env, `report:w${w.id}`, 20, DAY, now)) return json({ error: "rate_limited", message: "Too many reports today. Please try again tomorrow." }, 429);
    await note(env, [`report:w${w.id}`], now);
    // One report per account per comment; only the very first report of a comment emails the owners.
    const ins = await env.DB.prepare("INSERT OR IGNORE INTO writing_comment_reports (comment_id, writer_id, created_at) VALUES (?1, ?2, ?3)").bind(c.id, w.id, now).run();
    if (ins.meta.changes) {
      const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM writing_comment_reports WHERE comment_id = ?1").bind(c.id).first<{ n: number }>();
      if (n?.n === 1) await mail(env, owners(env), `Paite Daily: a comment was reported on "${plainMarks(c.title)}"`, `A comment by ${c.name} was reported.\n\nPiece: ${plainMarks(c.title)}\n${SITE}/writings/${c.slug}\n\nComment:\n${c.body}\n\nReviewers can delete it at ${SITE}/review/writings.html\n`);
    }
    return json({ ok: true });
  }

  const text = commentBody(b.body);
  if (!piece || !text) return fail("bad_request");
  if ((await limited(env, `comment:w${w.id}`, 5, HOUR, now)) || (await limited(env, `commentp:${piece.id}:w${w.id}`, 30, DAY, now))) return json({ error: "rate_limited", message: "Too many comments. Please try again later." }, 429);
  // The name is the account's name now; it is stored with the comment so the history stays as written.
  const [ins] = await env.DB.batch([
    env.DB.prepare("INSERT INTO writing_comments (writing_id, name, body, created_at, writer_id) VALUES (?1, ?2, ?3, ?4, ?5) RETURNING id").bind(piece.id, w.name, text, now, w.id),
    recordConsent(env, { kind: "comment", who: "writer:" + w.id, whoName: w.name, licence: "public-comment", terms: TERMS.comment, method: "notice", at: now }),
  ]);
  const r = ins.results[0] as { id: number };
  await note(env, [`comment:w${w.id}`, `commentp:${piece.id}:w${w.id}`], now);
  return json({ comment: { id: r!.id, name: w.name, body: text, createdAt: now } });
}

// ---- public pages ----
const KIND_LABEL: Record<string, string> = { article: "Article", poem: "Poem", story: "Story", note: "Note" };
// Paite names for the two main kinds, shown first with the English after a middot.
const KIND_PAITE: Record<string, string> = { poem: "Lavui", article: "Laigelh" };
const kindText = (k: string) => (KIND_PAITE[k] ? `${KIND_PAITE[k]} · ${KIND_LABEL[k]}` : KIND_LABEL[k] ?? k);

// ---- Panlate: the people behind the page ----
const ROW_MAX = 24;
type Person = { name: string; slug: string | null; avatar: string | null; n: number; unit: [string, string]; href?: string };
/** A recording voice's page: /writings/voice/<slug>, the slug made from the name as stored with the recordings. */
const voiceHref = (name: string) => `/writings/voice/${slugify(name, "voice")}`;
const initials = (name: string) => [...name.trim().split(/\s+/).slice(0, 2).map((w) => [...w][0] ?? "").join("").toUpperCase()].join("") || "?";
const hue = (name: string) => { let h = 0; for (const c of name.toLowerCase()) h = (h * 31 + c.codePointAt(0)!) % 360; return h; };
const person = (x: Person) => {
  const pic = x.avatar
    ? `<img src="${esc(x.avatar)}" alt="${esc(x.name)}" width="64" height="64" loading="lazy" decoding="async">`
    : `<span class="pav" style="--h:${hue(x.name)}" aria-hidden="true">${esc(initials(x.name))}</span>`;
  const inner = `${pic}<b>${esc(x.name)}</b><small>${x.n} ${x.n === 1 ? x.unit[0] : x.unit[1]}</small>`;
  const href = x.href ?? (x.slug ? `/writings/by/${x.slug}` : null);
  return `<li>${href ? `<a class="pp" href="${esc(href)}">${inner}</a>` : `<span class="pp">${inner}</span>`}</li>`;
};
const prow = (title: string, xs: Person[]) => xs.length
  ? `<section class="prow" aria-label="${esc(title)}"><h3>${esc(title)}</h3><ul>${xs.slice(0, ROW_MAX).map(person).join("")}</ul>${xs.length > ROW_MAX ? `<p class="wmeta">+${xs.length - ROW_MAX} more</p>` : ""}</section>` : "";

async function writerRow(env: Env, kinds: string[], unit: [string, string]): Promise<Person[]> {
  const { results } = await env.DB.prepare(
    `SELECT r.name, r.slug, r.avatar_key AS av, COUNT(*) AS n FROM writings w JOIN writers r ON r.id = w.writer_id
     WHERE w.status = 'published' AND w.kind IN (SELECT value FROM json_each(?1)) GROUP BY r.id ORDER BY MAX(w.published_at) DESC, r.id DESC`).bind(JSON.stringify(kinds)).all<{ name: string; slug: string; av: string | null; n: number }>();
  return results.map((r) => ({ name: r.name, slug: r.slug, avatar: r.av ? "/" + r.av : null, n: r.n, unit }));
}
/** Pictures for recording voices (they have no writer account), by lower-case name; files in public/voices/. */
const VOICE_PICS: Record<string, string> = { kyekym: "/voices/kyekym.webp?v=1" };
const voicePic = (name: string) => VOICE_PICS[name.toLowerCase().replace(/\s+/g, " ").trim()] ?? null;
/** Voice: people with accepted recordings, by the name stored with the recording (as /listen shows it; blank names are left out). Phone ids are never read. */
async function voiceRow(env: Env): Promise<Person[]> {
  const { results } = await env.DB.prepare(
    `SELECT trim(contributor_name) AS name, COUNT(*) AS n, MAX(created_at) AS last FROM recordings WHERE status = 'accepted' AND trim(COALESCE(contributor_name, '')) <> '' GROUP BY trim(contributor_name) ORDER BY last DESC`).all<{ name: string; n: number; last: string }>();
  // Spellings that differ only by case or spacing are one person; the busiest spelling is shown.
  const people = new Map<string, { name: string; top: number; n: number; last: string }>();
  for (const r of results) {
    const name = r.name.replace(/\s+/g, " "), key = name.toLowerCase(), p = people.get(key);
    if (!p) people.set(key, { name, top: r.n, n: r.n, last: r.last });
    else { p.n += r.n; if (r.n > p.top) { p.top = r.n; p.name = name; } if (r.last > p.last) p.last = r.last; }
  }
  return [...people.values()].sort((a, b) => (a.last < b.last ? 1 : a.last > b.last ? -1 : 0)).map((p) => ({ name: p.name, slug: null, href: voiceHref(p.name), avatar: voicePic(p.name), n: p.n, unit: ["recording", "recordings"] }));
}
async function panlate(env: Env): Promise<string> {
  const rows = [prow("Lavui · Poems", await writerRow(env, ["poem"], ["poem", "poems"])), prow("Laigelh / Thugelh · Articles", await writerRow(env, ["article", "story", "note"], ["piece", "pieces"])), prow("Aw · Voice", await voiceRow(env))].join("");
  return rows ? `<section class="panlate" aria-labelledby="h-panlate"><h2 id="h-panlate">Panlate</h2><p class="wmeta">The people behind Laikung Pa'n</p>${rows}</section>` : "";
}
const LANG_LABEL: Record<string, string> = { pck: "Paite", en: "English", mixed: "Paite and English" };
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const excerpt = (body: string, n = 200) => { const t = hideContacts(plainMarks(body)).replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n).trimEnd() + "…" : t; };

function shell(title: string, desc: string, canon: string, body: string, opts: { piece?: boolean; voice?: boolean } = {}): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)}</title>
<meta name="theme-color" content="#f5f1e8">
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${esc(canon)}">
<meta property="og:site_name" content="Paite Daily">
<meta property="og:type" content="${opts.piece ? "article" : "website"}">
<meta property="og:url" content="${esc(canon)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${SITE}/og.png?v=4">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(desc)}">
<meta name="twitter:image" content="${SITE}/og.png?v=4">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="icon" href="/favicon.ico" sizes="32x32">
<link rel="icon" href="/icons/emblem-small.svg" type="image/svg+xml">
<script>document.documentElement.className="js"</script>
<link rel="stylesheet" href="/style.css">
<script src="/theme.js"></script>
<link rel="stylesheet" href="/contributors.css">
<link rel="stylesheet" href="/writings.css">
<link rel="stylesheet" href="/marks.css?v=242">
<link rel="stylesheet" href="/desktop.css" media="(min-width: 1024px)">
</head>
<body class="cp blue${opts.piece ? " wpage" : ""}">
${dtop("writings")}
${body}
${FOOTER}
${opts.piece ? `<script src="/writings.js" defer></script>
<script src="/desk.js" defer></script>` : ""}${opts.voice ? `<script src="/strings.js"></script>
<script src="/play.js"></script>` : ""}
</body></html>`;
}

type Card = { id: number; kind: string; title: string; body: string; slug: string; published_at: number; updated_at: number; wname: string; wslug: string; reads: number };
const CARD_SQL = `SELECT w.id, w.kind, w.title, w.body, w.slug, w.published_at, w.updated_at, r.name AS wname, r.slug AS wslug,
  (SELECT COALESCE(SUM(n), 0) FROM writing_reads x WHERE x.writing_id = w.id) AS reads
  FROM writings w JOIN writers r ON r.id = w.writer_id WHERE w.status = 'published'`;
const card = (c: Card, byline = true) => `<article class="wcard"><h2><a href="/writings/${esc(c.slug)}">${renderMarks(c.title, { block: false })}</a></h2>
<p class="wmeta">${esc(kindText(c.kind))}${byline ? ` · <a href="/writings/by/${esc(c.wslug)}">${esc(c.wname)}</a>` : ""} · ${dayOf(c.published_at)} · ${c.reads} ${c.reads === 1 ? "read" : "reads"}</p>
<p class="wex">${esc(excerpt(c.body))}</p></article>`;
/** GET /api/writings/latest: the newest published pieces and the Panlate writers, for the front page's
    Laikung Pa'n band on wide screens: the lead piece and up to five more listed under Panlate.
    Titles and excerpts are plain text (markers stripped). */
async function latest(env: Env): Promise<Response> {
  const { results } = await env.DB.prepare(`${CARD_SQL} ORDER BY w.published_at DESC, w.id DESC LIMIT 6`).all<Card>();
  const writers = await writerRow(env, [...KINDS], ["piece", "pieces"]);
  const face = new Map(writers.map((p) => [p.slug, p.avatar]));
  const voices = await voiceRow(env);
  const people = [...writers.slice(0, 3).map((p) => ({ name: p.name, href: `/writings/by/${p.slug}`, avatar: p.avatar, line: `${p.n} ${p.n === 1 ? p.unit[0] : p.unit[1]}` })),
    ...voices.slice(0, 2).map((p) => ({ name: p.name, href: p.href!, avatar: p.avatar, line: `Aw · Voice · ${p.n} ${p.n === 1 ? "recording" : "recordings"}` }))];
  const body = {
    pieces: results.map((c) => ({ title: plainMarks(c.title), slug: c.slug, kind: kindText(c.kind), writer: c.wname, writerSlug: c.wslug, avatar: face.get(c.wslug) ?? null, date: dayOf(c.published_at), reads: c.reads, excerpt: excerpt(c.body, 260) })),
    people,
  };
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=300" } });
}
/** Wide screens only (style.css hides .wrail): the contents list (desk.js fills it from the piece's part
    titles) and the writer card beside the reading column. */
const rails = (w: { name: string; slug: string; honorific: string | null; avatar: string | null; pieces: number; reads: number; cc: boolean }) => {
  const init = w.name.split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0]!.toUpperCase()).join("");
  const face = w.avatar ? `<img class="lp-av" src="${esc(w.avatar)}" alt="" width="52" height="52" loading="lazy">` : `<span class="lp-av" aria-hidden="true">${esc(init)}</span>`;
  return `<aside class="wrail wrail-l" aria-label="Contents"><nav class="wtoc" hidden><p class="dt-kick">Contents</p></nav></aside>
<aside class="wrail wrail-r" aria-label="About the writer"><div class="wrc"><p class="dt-kick">About the Writer</p><div class="wrc-who">${face}<span><b>${w.honorific ? esc(w.honorific) + " " : ""}${esc(w.name)}</b>${w.pieces} ${w.pieces === 1 ? "piece" : "pieces"}</span></div><a class="dt-link" href="/writings/by/${esc(w.slug)}">All pieces by this writer &rarr;</a></div>
<ul class="wfacts"><li><span>Reads</span>${w.reads}</li><li><span>Rights</span>${w.cc ? "CC BY 4.0" : "With permission"}</li></ul>
<a class="dt-ghost" href="/write/">Write for Laikung Pa'n</a></aside>`;
};
const head = (back: string, label: string, h1: string, sub = "") => `<header class="hero"><div class="hero-nav"><a class="back" href="${back}"><span aria-hidden="true">&larr;</span> ${label}</a></div><h1>${h1}</h1>${sub}</header>`;

/** The HTML for /writings, /writings/by/<writer> and /writings/<slug>, or null for a path that is not one. */
export async function renderWritings(env: Env, url: URL, now: number): Promise<string | null> {
  const p = url.pathname;
  if (p === "/writings") {
    const kind = url.searchParams.get("kind") ?? "";
    const k = KINDS.includes(kind as never) ? kind : "";
    const page = Math.min(Math.max(1, Math.floor(Number(url.searchParams.get("page"))) || 1), 10_000);
    const { results } = await env.DB.prepare(`${CARD_SQL} ${k ? "AND w.kind = ?3" : "AND ?3 = ?3"} ORDER BY w.published_at DESC, w.id DESC LIMIT ?1 OFFSET ?2`).bind(PAGE + 1, (page - 1) * PAGE, k).all<Card>();
    const q = (kk: string, pg: number) => `/writings?${[kk && `kind=${kk}`, pg > 1 && `page=${pg}`].filter(Boolean).join("&")}`.replace(/\?$/, "");
    const tabs = ["", ...KINDS].map((x) => `<a href="${q(x, 1)}"${x === k ? ' aria-current="true"' : ""}>${x ? (KIND_PAITE[x] ? esc(`${KIND_PAITE[x]} · ${KIND_LABEL[x]}s`) : x === "story" ? "Stories" : KIND_LABEL[x] + "s") : "All"}</a>`).join("");
    const cards = results.slice(0, PAGE).map((c) => card(c)).join("\n") || '<p class="wempty">Nothing here yet.</p>';
    const nav = `${page > 1 ? `<a href="${q(k, page - 1)}">&larr; Newer</a>` : ""}${results.length > PAGE ? `<a href="${q(k, page + 1)}">Older &rarr;</a>` : ""}`;
    return shell("Laikung Pa'n · Paite Daily", "Articles, poems and notes by the Paite community.", `${SITE}/writings`,
      `${head("/", "Paite Daily", "Laikung Pa'n", '<p>Articles, poems and notes by the Paite community</p>')}
<main class="gl wl">${await panlate(env)}<nav class="wtabs" aria-label="Kind">${tabs}</nav>
${cards}
<nav class="wpager">${nav}</nav>
<p class="wmeta"><a href="/books">Laibu: books to read online</a> · <a href="/write/">Write for this page</a></p>
<p class="wmeta"><a href="/read">Learning Paite? Try the graded readers</a></p></main>`);
  }
  const vo = /^\/writings\/voice\/([a-z0-9-]{1,80})$/.exec(p);
  if (vo) {
    // Every accepted recording whose stored name makes this slug (spellings that differ by case or spacing are one person).
    const { results: all } = await env.DB.prepare(
      `SELECT r.id, r.paite, s.english, trim(r.contributor_name) AS name FROM recordings r JOIN sentences s ON s.id = r.sentence_id
       WHERE r.status = 'accepted' AND trim(COALESCE(r.contributor_name, '')) <> '' ORDER BY r.id DESC`).all<{ id: number; paite: string; english: string; name: string }>();
    const clips = all.filter((c) => slugify(c.name, "voice") === vo[1]);
    if (!clips.length) return null;
    const tally = new Map<string, number>();
    for (const c of clips) { const n = c.name.replace(/\s+/g, " "); tally.set(n, (tally.get(n) ?? 0) + 1); }
    const name = [...tally].sort((a, b) => b[1] - a[1])[0][0];
    const pic = voicePic(name);
    const face = pic ? `<img class="wprof-av" src="${esc(pic)}" alt="${esc(name)}" width="96" height="96" decoding="async">` : `<span class="wprof-av" aria-hidden="true">${esc(initials(name))}</span>`;
    const profile = `<section class="wprof">${face}<div class="wprof-text"><p class="wprof-hon">Aw · Voice</p><p class="wmeta">${clips.length} ${clips.length === 1 ? "recording" : "recordings"}</p><p class="wbio">Reads checked Paite sentences aloud for Paite Daily, so learners can hear how they are said.</p></div></section>`;
    const item = (c: { id: number; paite: string; english: string }) => `<li><b class="w" lang="pck">${esc(c.paite)}</b><p class="m">${esc(c.english)}</p><span class="play-row"><button type="button" class="play" data-audio="${c.id}" aria-label="Listen"></button></span></li>`;
    return shell(`${name} · Aw · Paite Daily`, `${clips.length} Paite recordings read by ${name} on Paite Daily.`, `${SITE}${p}`,
      `${head("/writings", "Laikung Pa'n", esc(name))}
<main class="gl wl">${profile}
<section class="wsec so" aria-labelledby="h-rec"><h2 id="h-rec">Aw · Recordings</h2><ul class="rows">${clips.map(item).join("")}</ul></section>
<p class="wmeta">Recordings are shared under CC BY 4.0. <a href="/listen">Listen to every voice</a></p></main>`, { voice: true });
  }
  const by = /^\/writings\/by\/([a-z0-9-]{1,80})$/.exec(p);
  if (by) {
    const w = await env.DB.prepare("SELECT id, name, bio, honorific, avatar_key FROM writers WHERE slug = ?1").bind(by[1]).first<{ id: number; name: string; bio: string | null; honorific: string | null; avatar_key: string | null }>();
    if (!w) return null;
    const { results } = await env.DB.prepare(`${CARD_SQL} AND w.writer_id = ?1 ORDER BY w.published_at DESC, w.id DESC LIMIT 200`).bind(w.id).all<Card>();
    // His or her books on /books: books.author is free text, matched to the writer's name.
    const { results: books } = await env.DB.prepare(
      "SELECT slug, title, year, pages, cover_key FROM books WHERE status = 'ready' AND readable = 1 AND slug IS NOT NULL AND lower(trim(author)) = lower(trim(?1)) ORDER BY year, id").bind(w.name)
      .all<{ slug: string; title: string; year: string | null; pages: number; cover_key: string | null }>();
    const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
    const face = w.avatar_key
      ? `<img class="wprof-av" src="/${esc(w.avatar_key)}" alt="${esc(w.name)}" width="96" height="96" decoding="async">`
      : `<span class="wprof-av" aria-hidden="true">${esc(initials(w.name))}</span>`;
    const counts = [results.length && plural(results.length, "piece", "pieces"), books.length && plural(books.length, "book", "books")].filter(Boolean).join(" · ");
    const profile = `<section class="wprof">${face}<div class="wprof-text"><p class="wprof-hon">${w.honorific ? `${esc(w.honorific)} · ` : ""}Writer</p>${counts ? `<p class="wmeta">${counts}</p>` : ""}${w.bio ? `<p class="wbio">${esc(w.bio)}</p>` : ""}</div></section>`;
    const cover = (b: { slug: string; title: string; cover_key: string | null }) => b.cover_key
      ? `<img src="/books/${esc(b.slug)}/cover?v=${esc(b.cover_key.split("-cover-")[1]?.replace(/\.webp$/, "") ?? "1")}" alt="" width="120" height="160" loading="lazy" decoding="async">`
      : `<span class="wbook-blank">${esc(b.title)}</span>`;
    const shelf = books.length ? `<section class="wsec" aria-labelledby="h-books"><h2 id="h-books">Laibu · Books</h2><div class="wbooks">${books.map((b) =>
      `<a class="wbook" href="/books/${esc(b.slug)}"><span class="wbook-cover">${cover(b)}</span><span class="wbook-text"><b>${esc(b.title)}</b><small>${[b.year, plural(b.pages, "page", "pages")].filter(Boolean).map((x) => esc(String(x))).join(" · ")}</small><i>Read online <span aria-hidden="true">&rarr;</span></i></span></a>`).join("")}</div></section>` : "";
    const pieces = results.map((c) => card(c, false)).join("\n");
    return shell(`${w.name} · Laikung Pa'n · Paite Daily`, w.bio ?? `Writing${books.length ? " and books" : ""} by ${w.name} on Paite Daily.`, `${SITE}${p}`,
      `${head("/writings", "Laikung Pa'n", esc(w.name))}
<main class="gl wl">${profile}
${shelf}
${pieces ? `<section class="wsec" aria-labelledby="h-pieces"><h2 id="h-pieces">Laigelh · Writing</h2>${pieces}</section>` : books.length ? "" : '<p class="wempty">No published writing yet.</p>'}</main>`);
  }
  const m = /^\/writings\/([a-z0-9-]{1,200})$/.exec(p);
  if (!m) return null;
  const c = await env.DB.prepare(`${CARD_SQL} AND w.slug = ?1`).bind(m[1]).first<Card & { lang: string }>();
  if (!c) return null;
  const { lang, licence, honorific, av, pieces } = (await env.DB.prepare("SELECT w.lang, w.licence, r.honorific, r.avatar_key AS av, (SELECT COUNT(*) FROM writings x WHERE x.writer_id = r.id AND x.status = 'published') AS pieces FROM writings w JOIN writers r ON r.id = w.writer_id WHERE w.id = ?1").bind(c.id).first<{ lang: string; licence: string; honorific: string | null; av: string | null; pieces: number }>())!;
  // Writers' own pieces are CC BY; a piece published from a wiki source shared with the author's permission is not.
  const licenceLine = licence === "CC-BY-4.0"
    ? `CC BY 4.0 — you may reuse this with credit to ${esc(c.wname)}`
    : `Published here with the permission of ${honorific ? esc(honorific) + " " : ""}${esc(c.wname)}. All rights stay with the author; please ask before reusing it.`;
  const { results: cs } = await env.DB.prepare("SELECT id, name, body, created_at FROM writing_comments WHERE writing_id = ?1 AND deleted_at IS NULL ORDER BY created_at, id").bind(c.id).all<{ id: number; name: string; body: string; created_at: number }>();
  // "Edited" only after a reviewer edit or restore; a writer saving a pending draft also bumps updated_at.
  const editedAt = (await env.DB.prepare("SELECT MAX(created_at) AS at FROM writing_log WHERE writing_id = ?1 AND action IN ('edit','restore')").bind(c.id).first<{ at: number | null }>())?.at ?? null;
  const lines = (t: string) => t.split("\n").map((l) => renderMarks(l, { block: false })).join("<br>");
  const comments = cs.map((x) => `<li data-id="${x.id}"><b>${esc(x.name)}</b> <span class="wmeta">${dayOf(x.created_at)}</span><p>${lines(hideContacts(x.body))}</p></li>`).join("\n");
  const plainTitle = plainMarks(c.title);
  // The same piece in another language: the original this one translates, and translations of this one.
  const { results: tr } = await env.DB.prepare(
    `SELECT x.slug, x.title, x.lang, CASE WHEN x.id = (SELECT translation_of FROM writings WHERE id = ?1) THEN 1 ELSE 0 END AS original
     FROM writings x WHERE x.status = 'published' AND x.id <> ?1
       AND (x.id = (SELECT translation_of FROM writings WHERE id = ?1) OR x.translation_of = ?1) ORDER BY original DESC, x.id`,
  ).bind(c.id).all<{ slug: string; title: string; lang: string; original: number }>();
  const mirror = tr.map((t) => `<p class="wmirror"><span>${t.original ? "Original in" : "Also in"} ${esc(LANG_LABEL[t.lang] ?? t.lang)}:</span> <a href="/writings/${esc(t.slug)}" hreflang="${t.lang === "pck" ? "pck" : t.lang === "en" ? "en" : ""}">${renderMarks(t.title, { block: false })}</a></p>`).join("");
  const body = `${head("/writings", "Laikung Pa'n", renderMarks(c.title, { block: false }))}
<main class="gl wl" data-slug="${esc(c.slug)}">
${rails({ name: c.wname, slug: c.wslug, honorific, avatar: av ? "/" + av : null, pieces, reads: c.reads, cc: licence === "CC-BY-4.0" })}
<div class="wpiece"><p class="wmeta">${esc(kindText(c.kind))} · ${esc(LANG_LABEL[lang] ?? lang)} · by <a href="/writings/by/${esc(c.wslug)}">${esc(c.wname)}</a> · ${dayOf(c.published_at)}${editedAt ? ` · Edited ${dayOf(editedAt)}` : ""} · ${c.reads} ${c.reads === 1 ? "read" : "reads"}</p>
${mirror}<div class="wbody" lang="${lang === "pck" ? "pck" : lang === "en" ? "en" : "und"}">${renderMarks(hideContacts(c.body), { block: true })}</div>
<p class="wlicence">${licenceLine}</p></div>
<section class="wcomments"><h2>Comments</h2>
<ul>${comments || ""}</ul>${cs.length ? "" : '<p class="wempty">No comments yet.</p>'}
<div id="cbox" class="wcbox"><noscript><p class="wmeta"><a href="/write/?next=/writings/${esc(c.slug)}">Sign in</a> to comment (this needs JavaScript).</p></noscript></div></section></main>`;
  return shell(`${plainTitle} · ${c.wname} · Paite Daily`, excerpt(c.body, 160), `${SITE}/writings/${c.slug}`, body, { piece: true });
}

/** GET /avatars/<file>: a writer's picture from R2. */
export async function publicAvatar(env: Env, pathname: string): Promise<Response> {
  const m = /^\/avatars\/(w[0-9]+-[0-9a-f]{16}\.webp)$/.exec(pathname);
  const obj = m ? await env.WIKI_FILES.get("avatars/" + m[1]) : null;
  return obj ? new Response(obj.body, { headers: { "content-type": "image/webp", "cache-control": "public, max-age=31536000, immutable", "x-content-type-options": "nosniff" } }) : json({ error: "not_found" }, 404);
}
