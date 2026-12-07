import { isOwner } from "./access";
import { recordConsent, TERMS } from "./consent";
import { lookupWord, slugOf } from "./dictionary";
import { ownBinds, ownSql, type Me } from "./own";
import { CONSENT, MAX_BYTES, MAX_MS, stream, TYPES } from "./recordings";
import { cleanText, isId } from "./text";
import { json, type Contributor, type Env } from "./types";

// Say this word: a visitor records one dictionary word. Same rules as sentence recordings (src/recordings.ts):
// consent on every upload, size and length limits, one reviewer's accept publishes it at /audio/w/<id>.

/** Whether the slug is a Paite headword of the dictionary. */
export const isHeadword = (slug: string): boolean => !!slug && lookupWord(slug).some((w) => w.lang === "pck" && w.slug === slug);

/** POST /api/word-recordings?slug=…&word=…: the body is the audio. */
export async function submitWordRecording(req: Request, env: Env, phoneId: string, now: number, who?: Contributor): Promise<Response> {
  const url = new URL(req.url);
  const slug = url.searchParams.get("slug") ?? "";
  const word = cleanText(url.searchParams.get("word"), 80);
  const ms = Number(req.headers.get("X-Duration"));
  const mime = (req.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (!word || slugOf(word) !== slug || !isHeadword(slug) || !TYPES.includes(mime) || !Number.isInteger(ms) || ms < 300 || ms > MAX_MS) return json({ error: "bad_request" }, 400);
  if (req.headers.get("X-Consent") !== CONSENT) return json({ error: "consent_required" }, 400);
  const declared = Number(req.headers.get("content-length"));
  if (declared > MAX_BYTES) return json({ error: "too_large" }, 413);
  const audio = await req.arrayBuffer();
  if (audio.byteLength < 200 || audio.byteLength > MAX_BYTES) return json({ error: audio.byteLength > MAX_BYTES ? "too_large" : "bad_request" }, audio.byteLength > MAX_BYTES ? 413 : 400);

  const key = `words/${slug}/${crypto.randomUUID()}.${mime.split("/")[1]}`;
  await env.AUDIO.put(key, audio, { httpMetadata: { contentType: mime } });
  const name = who ? { n: who.name } : await env.DB.prepare("SELECT contributor_name AS n FROM answers WHERE phone_id = ?1 AND contributor_name IS NOT NULL ORDER BY id DESC LIMIT 1").bind(phoneId).first<{ n: string }>();
  // 5 a minute per phone, and at most 2 live clips of one word per phone, checked inside the insert.
  let inserted = 0;
  try {
    inserted = (await env.DB.batch([env.DB.prepare(
      `INSERT INTO word_recordings (slug, word, phone_id, contributor_name, r2_key, mime, bytes, duration_ms, consent, writer_id)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?11
       WHERE (SELECT count(*) FROM word_recordings WHERE phone_id = ?3 AND created_at >= datetime(?10 / 1000, 'unixepoch', '-1 minute')) < 5
         AND (SELECT count(*) FROM word_recordings WHERE slug = ?1 AND phone_id = ?3 AND status != 'rejected') < 2`,
    ).bind(slug, word, phoneId, name?.n ?? null, key, mime, audio.byteLength, ms, CONSENT, now, who?.writerId ?? null),
      recordConsent(env, { kind: "word_recording", who: who ? "writer:" + who.writerId : "phone:" + phoneId, whoName: name?.n ?? null, licence: CONSENT, terms: TERMS.wordRecording, method: "checkbox", at: now })])
    )[0].meta.changes;
  } catch (e) { await env.AUDIO.delete(key); throw e; }
  if (!inserted) { await env.AUDIO.delete(key); return json({ error: "slow_down" }, 429); }
  return json({ ok: true });
}

/** GET /audio/w/<id>: only clips a reviewer accepted. */
export async function publicWordAudio(env: Env, pathname: string): Promise<Response> {
  const id = Number(pathname.slice("/audio/w/".length));
  if (!isId(id)) return json({ error: "not_found" }, 404);
  const r = await env.DB.prepare("SELECT r2_key FROM word_recordings WHERE id = ?1 AND status = 'accepted'").bind(id).first<{ r2_key: string }>();
  return r ? stream(env, r.r2_key, "public, max-age=86400") : json({ error: "not_found" }, 404);
}

/** The reviewer lane for word clips, under /review/api/recordings/words. Null when the path is not one of them. */
export async function handleWordRecordingReview(req: Request, pathname: string, b: Record<string, unknown>, env: Env, email: string, me?: Me): Promise<Response | null> {
  if (!pathname.startsWith("/review/api/recordings/words")) return null;
  const own = ownSql("r.phone_id", "r.contributor_name", "r.created_at", { e: 1, n: 2, o: 3, t: 4 });
  const notOwn = me ? ` AND NOT ${own}` : "";
  const binds = me ? ownBinds(me) : [];
  if (pathname === "/review/api/recordings/words" && req.method === "GET") {
    const { results } = await env.DB.prepare(
      `SELECT r.id, r.word, r.contributor_name AS contributor, r.duration_ms AS durationMs, r.created_at AS createdAt
       FROM word_recordings r WHERE r.status = 'pending'${notOwn} ORDER BY r.id LIMIT 20`,
    ).bind(...binds).all();
    const w = await env.DB.prepare(`SELECT count(*) AS n FROM word_recordings r WHERE r.status = 'pending'${notOwn}`).bind(...binds).first<{ n: number }>();
    return json({ items: results, waiting: w!.n });
  }
  if (pathname === "/review/api/recordings/words/audio" && req.method === "GET") {
    const id = Number(new URL(req.url).searchParams.get("id"));
    if (!isId(id)) return json({ error: "bad_request" }, 400);
    const r = await env.DB.prepare("SELECT r2_key FROM word_recordings WHERE id = ?1").bind(id).first<{ r2_key: string }>();
    return r ? stream(env, r.r2_key, "private, no-store") : json({ error: "not_found" }, 404);
  }
  if (pathname === "/review/api/recordings/words/decide" && req.method === "POST") {
    const blank = b.note === undefined || b.note === null || (typeof b.note === "string" && !b.note.trim());
    const note = blank ? null : cleanText(b.note, 300);
    if (!isId(b.id) || !["accept", "reject"].includes(b.decision as string) || (!blank && !note)) return json({ error: "bad_request" }, 400);
    if (me && !me.owner && (await env.DB.prepare(`SELECT 1 AS ok FROM word_recordings r WHERE r.id = ?5 AND r.status = 'pending' AND ${own}`).bind(...binds, b.id).first())) {
      return json({ error: "own_submission", message: "This is your own submission. Another reviewer will check it." }, 409);
    }
    const r = await env.DB.prepare("UPDATE word_recordings SET status = ?2, reviewed_by = ?3, reviewed_at = datetime('now'), review_note = ?4 WHERE id = ?1 AND status = 'pending'")
      .bind(b.id, b.decision === "accept" ? "accepted" : "rejected", email, note).run();
    return r.meta.changes ? json({ ok: true }) : json({ error: "not_found" }, 404);
  }
  if (pathname === "/review/api/recordings/words/undo" && req.method === "POST") {
    if (!isId(b.id)) return json({ error: "bad_request" }, 400);
    const r = await env.DB.prepare("UPDATE word_recordings SET status = 'pending', reviewed_by = NULL, reviewed_at = NULL, review_note = NULL WHERE id = ?1 AND status != 'pending' AND (lower(reviewed_by) = lower(?2) OR ?3)")
      .bind(b.id, email, isOwner(env, email) ? 1 : 0).run();
    return r.meta.changes ? json({ ok: true }) : json({ error: "nothing_to_undo" }, 404);
  }
  return json({ error: "not_found" }, 404);
}
