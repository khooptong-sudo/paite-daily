import { hashIp } from "./apply";
import { accountSession } from "./login";
import { MAX_BYTES, TYPES } from "./recordings";
import { answerSayRequests, insertRequest } from "./say";
import { readSession } from "./session";
import { cleanText, isId, normaliseEnglish } from "./text";
import { json, type Deps, type Env } from "./types";

// Voice questions (plan 058). Private: only reviewers hear the audio, which is deleted once a person has written
// the question down in English or turned it down, and in any case after 30 days. Never public, never exported.
const DAY_MS = 86_400_000, EXPIRE_MS = 30 * DAY_MS, PER_PHONE = 3, PER_IP = 30;

export async function askByVoice(req: Request, env: Env, deps: Deps): Promise<Response> {
  const url = new URL(req.url), from = req.headers.get("Origin");
  if (from !== null && from !== url.origin) return json({ error: "cross_site" }, 403);
  const now = deps.now();
  const phone = await readSession(req.headers.get("X-Session"), now, env.SESSION_SECRET);
  if (!phone) return json({ error: "no_session" }, 401);
  const mime = (req.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (!TYPES.includes(mime)) return json({ error: "bad_type" }, 415);
  const ms = Number(req.headers.get("X-Duration"));
  if (!Number.isInteger(ms) || ms < 1000 || ms > 20_000) return json({ error: "bad_request" }, 400);
  if (Number(req.headers.get("content-length")) > MAX_BYTES) return json({ error: "too_large" }, 413);
  const ip = await hashIp(req.headers.get("CF-Connecting-IP") ?? "unknown", env.SESSION_SECRET), since = now - DAY_MS;
  const n = await env.DB.prepare(
    `SELECT (SELECT count(*) FROM say_voice WHERE phone_id = ?1 AND created_at > ?3) AS p,
            (SELECT count(*) FROM say_voice WHERE ip_hash = ?2 AND created_at > ?3) + (SELECT count(*) FROM say_requests WHERE ip_hash = ?2 AND created_at > ?3) AS i`,
  ).bind(phone, ip, since).first<{ p: number; i: number }>();
  if ((n?.p ?? 0) >= PER_PHONE || (n?.i ?? 0) >= PER_IP) return json({ error: "slow_down" }, 429);
  const audio = await req.arrayBuffer();
  if (audio.byteLength > MAX_BYTES) return json({ error: "too_large" }, 413);
  if (audio.byteLength < 200) return json({ error: "bad_request" }, 400);
  const acct = await accountSession(req, env, now);
  const emailMe = url.searchParams.get("email") === "1" && !!acct?.email && acct.verified ? 1 : 0;
  const r2 = `say/${crypto.randomUUID()}.${mime.split("/")[1]}`;
  await env.AUDIO.put(r2, audio, { httpMetadata: { contentType: mime } });
  try {
    const r = await env.DB.prepare("INSERT INTO say_voice (phone_id, writer_id, email_me, ip_hash, r2_key, mime, bytes, duration_ms, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)")
      .bind(phone, acct?.writerId ?? null, emailMe, ip, r2, mime, audio.byteLength, ms, now).run();
    return json({ ok: true, id: r.meta.last_row_id });
  } catch (e) { await env.AUDIO.delete(r2); throw e; }
}

/** Reviewer lane. Null when the path is not a say-voice path. */
export async function handleSayVoiceReview(req: Request, pathname: string, b: Record<string, unknown>, env: Env, email: string, now: number): Promise<Response | null> {
  if (!pathname.startsWith("/review/api/say-voice")) return null;
  if (pathname === "/review/api/say-voice" && req.method === "GET") {
    const { results } = await env.DB.prepare("SELECT id, created_at, duration_ms FROM say_voice WHERE status = 'pending' ORDER BY created_at LIMIT 20").all();
    const w = await env.DB.prepare("SELECT count(*) AS n FROM say_voice WHERE status = 'pending'").first<{ n: number }>();
    return json({ items: results, waiting: w!.n }, 200, "no-store");
  }
  const m = pathname.match(/^\/review\/api\/say-voice\/(\d+)\/(audio|write|decline)$/);
  const id = m ? Number(m[1]) : 0;
  if (!m || !isId(id)) return json({ error: "not_found" }, 404);
  const row = await env.DB.prepare("SELECT phone_id, writer_id, email_me, ip_hash, r2_key FROM say_voice WHERE id = ?1 AND status = 'pending'").bind(id)
    .first<{ phone_id: string; writer_id: number | null; email_me: number; ip_hash: string | null; r2_key: string | null }>();
  if (!row || !row.r2_key) return json({ error: "not_found" }, 404);
  if (m[2] === "audio" && req.method === "GET") {
    const obj = await env.AUDIO.get(row.r2_key);
    return obj ? new Response(obj.body, { headers: { "content-type": obj.httpMetadata?.contentType || "audio/webm", "cache-control": "private, no-store" } }) : json({ error: "not_found" }, 404);
  }
  if (req.method !== "POST") return json({ error: "not_found" }, 404);
  const done = async (sql: string, ...bind: unknown[]) => {
    const r = await env.DB.prepare(sql).bind(...bind).run();
    if (!r.meta.changes) return json({ error: "not_found" }, 404);
    await env.AUDIO.delete(row.r2_key!);
    return json({ ok: true });
  };
  if (m[2] === "decline") return done("UPDATE say_voice SET status = 'declined', r2_key = NULL, reviewed_by = ?2, reviewed_at = ?3 WHERE id = ?1 AND status = 'pending'", id, email.toLowerCase(), now);
  const english = cleanText(b.english, 120);
  if (!english || english.length < 2 || !/\p{L}/u.test(english)) return json({ error: "bad_request" }, 400);
  const open = await env.DB.prepare("SELECT id FROM say_requests WHERE phone_id = ?1 AND english_key = ?2 AND answered_at IS NULL").bind(row.phone_id, normaliseEnglish(english)).first<{ id: number }>();
  const rid = open?.id ?? (await insertRequest(env, english, row.phone_id, row.writer_id, row.email_me, row.ip_hash, now));
  const res = await done("UPDATE say_voice SET status = 'written', english = ?2, request_id = ?3, r2_key = NULL, reviewed_by = ?4, reviewed_at = ?5 WHERE id = ?1 AND status = 'pending'", id, english, rid, email.toLowerCase(), now);
  if (res.ok && rid) await answerSayRequests(env, now, rid).catch(() => null);
  return res;
}

/** Pending voice questions older than 30 days: the audio goes, the row stays as 'expired'. */
export async function expireVoice(env: Env, now: number): Promise<number> {
  const { results } = await env.DB.prepare("SELECT id, r2_key FROM say_voice WHERE status = 'pending' AND created_at < ?1 ORDER BY created_at LIMIT 50").bind(now - EXPIRE_MS).all<{ id: number; r2_key: string | null }>();
  for (const r of results ?? []) {
    if (r.r2_key) await env.AUDIO.delete(r.r2_key);
    await env.DB.prepare("UPDATE say_voice SET status = 'expired', r2_key = NULL WHERE id = ?1 AND status = 'pending'").bind(r.id).run();
  }
  return (results ?? []).length;
}
