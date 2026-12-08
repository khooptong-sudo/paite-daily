import { isOwner } from "./access";
import { recordConsent, TERMS, withdrawConsent } from "./consent";
import { esc } from "./contributors";
import { dtop } from "./dtop";
import { toBase64Utf8 } from "./export";
import { FOOTER } from "./footer";
import { TRUST, sha256Hex, withdrawSource } from "./kb";
import { entityResolver } from "./kbentity";
import { hideContacts } from "./privacy";
import { pwId } from "./pwid";
import { cleanText, isId } from "./text";
import { json, type Env } from "./types";
import { limited, note, type Writer } from "./writings";
import { CONSENT_LABEL, MAX_MS, fmtTime, segmentRanges } from "../public/record/oralcore.js";

// Oral histories (plans/033-recording-kit.md). A writer records an elder on a phone (/record/); the page sends the
// recording in segments, each a complete playable file. A reviewer listens, checks the consent is heard at 0:00,
// and accepts. Choices: 'open' (public, open dataset), 'wiki' (public on Paite Wiki, not in datasets), 'archive' (never public).

const SITE = "https://paite.lamkalabs.com";
const HOUR = 3_600_000;
export const MAX_SEG_BYTES = 10 * 1024 * 1024;
export const MAX_SEGMENTS = 40;
const MAX_SEG_MS = 15 * 60_000;
const MAX_UPLOADING = 3;
export const TYPES = ["audio/webm", "audio/ogg", "audio/mp4"];
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

export type Choice = "open" | "wiki" | "archive";
const CHOICES: Record<Choice, { licence: string; terms: string }> = {
  open: { licence: "CC-BY-4.0", terms: TERMS.oralOpen },
  wiki: { licence: "permission:listen-on-paite-wiki", terms: TERMS.oralWiki },
  archive: { licence: "permission:archive-only", terms: TERMS.oralArchive },
};
const isChoice = (v: unknown): v is Choice => typeof v === "string" && Object.hasOwn(CHOICES, v);

type Rec = {
  id: number; writer_id: number; interviewer: string; speaker_name: string | null; show_name: number; clan: string | null; village: string | null;
  birth_year: string | null; place: string | null; language: string; recorded_at: number; consent_choice: Choice; status: string;
  segments_expected: number | null; duration_ms: number | null; marks: string; summary: string | null; transcript: string | null;
  review_note: string | null; wiki_source_id: number | null; created_at: number;
};
export type Mark = { ms: number; label: string };
type Part = { n: number; text: string };
type Seg = { n: number; mime: string; bytes: number; duration_ms: number; sha256: string };

const fail = (error: string, status = 400) => json({ error }, status);
const SEGS = (env: Env, id: number) => env.DB.prepare("SELECT n, mime, bytes, duration_ms, sha256 FROM oral_segments WHERE recording_id = ?1 ORDER BY n").bind(id).all<Seg>().then((r) => r.results);
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

/** The speaker as the public may see them: the name only when the elder chose that. */
export const speakerOf = (r: Pick<Rec, "speaker_name" | "show_name" | "village">) =>
  r.show_name && r.speaker_name ? r.speaker_name : `A Paite elder${r.village ? " from " + r.village : ""}`;
const yearOf = (r: Pick<Rec, "recorded_at">) => String(new Date(r.recorded_at).getUTCFullYear());
export const titleOf = (r: Rec) => `${speakerOf(r)}${r.show_name && r.speaker_name && r.village ? ", " + r.village : ""}: oral history, ${yearOf(r)}`;
export const marksOf = (r: Pick<Rec, "marks">): Mark[] => { try { return JSON.parse(r.marks) as Mark[]; } catch { return []; } };
export const partsOf = (r: Pick<Rec, "transcript">): Part[] => { try { return r.transcript ? (JSON.parse(r.transcript) as Part[]) : []; } catch { return []; } };

/** Marks from a request: up to 200, each {ms, label}; null when anything is off. Sorted by time. */
export function readMarks(v: unknown): Mark[] | null {
  if (!Array.isArray(v) || v.length > 200) return null;
  const out: Mark[] = [];
  for (const m of v) {
    if (!m || typeof m !== "object") return null;
    const { ms, label } = m as Record<string, unknown>;
    if (typeof ms !== "number" || !Number.isInteger(ms) || ms < 0 || ms > MAX_MS + 600_000) return null;
    const l = typeof label === "string" ? (label.trim() === "" ? "" : cleanText(label, 120)) : null;
    if (l === null) return null;
    out.push({ ms, label: l });
  }
  return out.sort((a, b) => a.ms - b.ms);
}
/** A typed transcript: [{n, text}] per segment. */
export function readTranscript(v: unknown): Part[] | null {
  if (!Array.isArray(v) || v.length > MAX_SEGMENTS) return null;
  const out: Part[] = [];
  for (const p of v) {
    if (!p || typeof p !== "object") return null;
    const { n, text } = p as Record<string, unknown>;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > MAX_SEGMENTS || typeof text !== "string") return null;
    const t = text.normalize("NFC").trim();
    if (t.length > 20_000 || CONTROL.test(t)) return null;
    if (t) out.push({ n, text: t });
  }
  return out;
}
const optional = (v: unknown, max: number): string | null | undefined => (v === undefined || v === null || (typeof v === "string" && !v.trim()) ? null : (cleanText(v, max) ?? undefined));

// ---------------------------------------------------------------------------------------------------- writer

/** /write/api/oral... for a signed-in writer. Null when the path is not an oral path. */
export async function handleOralWriter(req: Request, env: Env, w: Writer, sub: string, b: Record<string, unknown>, now: number): Promise<Response | null> {
  if (sub !== "/oral" && !sub.startsWith("/oral/")) return null;
  if (sub === "/oral" && req.method === "GET") {
    const { results } = await env.DB.prepare(
      `SELECT r.id, r.status, r.speaker_name, r.show_name, r.village, r.consent_choice AS choice, r.segments_expected AS expected, r.duration_ms AS durationMs, r.recorded_at AS recordedAt, r.review_note AS note,
              (SELECT count(*) FROM oral_segments s WHERE s.recording_id = r.id) AS have
         FROM oral_recordings r WHERE r.writer_id = ?1 ORDER BY r.id DESC LIMIT 100`,
    ).bind(w.id).all<{ id: number; status: string; speaker_name: string | null; show_name: number; village: string | null; choice: Choice; expected: number | null; durationMs: number | null; recordedAt: number; note: string | null; have: number }>();
    return json({ items: results.map((r) => ({ id: r.id, status: r.status, speaker: r.speaker_name || speakerOf(r), village: r.village, choice: r.choice, expected: r.expected, have: r.have, durationMs: r.durationMs, recordedAt: r.recordedAt, note: r.note, url: r.status === "accepted" && r.choice !== "archive" ? `/oral/${r.id}` : null })) });
  }
  if (sub === "/oral" && req.method === "POST") {
    if (!isChoice(b.consent)) return fail("bad_request");
    if (b.agree !== true) return json({ error: "consent_required", message: "Please tick the box to say you read the consent words to the elder and they agreed." }, 400);
    const f = { speaker: optional(b.speakerName, 80), clan: optional(b.clan, 60), village: optional(b.village, 80), birth: optional(b.birthYear, 20), place: optional(b.place, 120), language: optional(b.language, 10) ?? "pck" };
    if (Object.values(f).includes(undefined as never) || !["pck", "en", "mixed"].includes(f.language)) return fail("bad_request");
    const show = b.showName === true && !!f.speaker;
    if ((await limited(env, `oral:${w.id}`, 10, HOUR, now)) || ((await env.DB.prepare("SELECT count(*) AS n FROM oral_recordings WHERE writer_id = ?1 AND status = 'uploading'").bind(w.id).first<{ n: number }>())!.n >= MAX_UPLOADING)) {
      return json({ error: "slow_down", message: "Too many recordings at once. Finish sending the others first." }, 429);
    }
    await note(env, [`oral:${w.id}`], now);
    const c = CHOICES[b.consent];
    const r = await env.DB.batch([
      env.DB.prepare("INSERT INTO oral_recordings (writer_id, interviewer, speaker_name, show_name, clan, village, birth_year, place, language, recorded_at, consent_choice, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?10)")
        .bind(w.id, w.name, f.speaker, show ? 1 : 0, f.clan, f.village, f.birth, f.place, f.language, now, b.consent),
      recordConsent(env, { kind: "oral_recording", who: "writer:" + w.id, whoName: f.speaker, licence: c.licence, terms: c.terms, method: "checkbox", evidence: "Spoken consent at 0:00 of the recording; interviewer ticked the box", at: now }),
    ]);
    return json({ ok: true, id: r[0].meta.last_row_id });
  }

  const m = /^\/oral\/(\d{1,10})(?:\/(seg\/(\d{1,3})|part\/(\d{1,3})|done|withdraw))?$/.exec(sub);
  if (!m) return fail("not_found", 404);
  const id = Number(m[1]);
  const rec = await env.DB.prepare("SELECT * FROM oral_recordings WHERE id = ?1 AND writer_id = ?2").bind(id, w.id).first<Rec>();
  if (!rec) return fail("not_found", 404);

  // The uploader can always hear their own recording (any status but withdrawn), including archive-only.
  if (m[4] && req.method === "GET") {
    const s = rec.status === "withdrawn" ? null : await env.DB.prepare("SELECT r2_key FROM oral_segments WHERE recording_id = ?1 AND n = ?2").bind(id, Number(m[4])).first<{ r2_key: string }>();
    return s ? streamPart(req, env, s.r2_key, "private, no-store") : fail("not_found", 404);
  }

  if (m[3] && req.method === "PUT") {
    const n = Number(m[3]);
    const mime = (req.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    const sha = (req.headers.get("X-Sha256") || "").toLowerCase();
    const ms = Number(req.headers.get("X-Duration") ?? 0);
    if (n < 1 || n > MAX_SEGMENTS || !TYPES.includes(mime) || !/^[0-9a-f]{64}$/.test(sha) || !Number.isInteger(ms) || ms < 0 || ms > MAX_SEG_MS) return fail("bad_request");
    if (Number(req.headers.get("content-length")) > MAX_SEG_BYTES) return fail("too_large", 413);
    if (await limited(env, `oralseg:${w.id}`, 300, HOUR, now)) return json({ error: "slow_down", message: "Too many parts sent. Please wait a while." }, 429);
    await note(env, [`oralseg:${w.id}`], now);
    const body = await req.arrayBuffer();
    if (body.byteLength > MAX_SEG_BYTES) return fail("too_large", 413);
    if (body.byteLength < 1 || hex(await crypto.subtle.digest("SHA-256", body)) !== sha) return fail("hash_mismatch");
    // Sending a part again is fine; a different part under the same number never replaces the original.
    const same = async () => {
      const x = await env.DB.prepare("SELECT sha256 FROM oral_segments WHERE recording_id = ?1 AND n = ?2").bind(id, n).first<{ sha256: string }>();
      return x ? (x.sha256 === sha ? json({ ok: true, n, sha256: sha, status: rec.status }) : fail("segment_exists", 409)) : null;
    };
    const dup = await same();
    if (dup) return dup;
    if (rec.status !== "uploading") return fail("not_uploading", 409);
    if (rec.segments_expected && n > rec.segments_expected) return fail("bad_request");
    const key = `oral/${id}/${n}.${mime.split("/")[1]}`;
    await env.AUDIO.put(key, body, { httpMetadata: { contentType: mime } });
    try {
      await env.DB.prepare("INSERT INTO oral_segments (recording_id, n, r2_key, mime, bytes, duration_ms, sha256, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)").bind(id, n, key, mime, body.byteLength, ms, sha, now).run();
    } catch (e) {
      const again = /UNIQUE constraint failed/.test(String(e)) ? await same() : null;
      if (again) return again;
      throw e;
    }
    return json({ ok: true, n, sha256: sha, status: await promote(env, id) });
  }

  if (m[2] === "done" && req.method === "POST") {
    const count = b.segments, total = b.durationMs, marks = readMarks(b.marks);
    if (!Number.isInteger(count) || (count as number) < 1 || (count as number) > MAX_SEGMENTS || !Number.isInteger(total) || (total as number) < 1 || (total as number) > MAX_MS + 60_000 || !marks) return fail("bad_request");
    if (rec.status !== "uploading") return json({ ok: true, status: rec.status });
    const top = await env.DB.prepare("SELECT max(n) AS n FROM oral_segments WHERE recording_id = ?1").bind(id).first<{ n: number | null }>();
    if ((top?.n ?? 0) > (count as number)) return fail("bad_request");
    await env.DB.prepare("UPDATE oral_recordings SET segments_expected = ?2, duration_ms = ?3, marks = ?4 WHERE id = ?1 AND status = 'uploading'").bind(id, count, total, JSON.stringify(marks)).run();
    return json({ ok: true, status: await promote(env, id) });
  }

  if (m[2] === "withdraw" && req.method === "POST") {
    const r = await withdrawOral(env, id, w.email ?? "writer:" + w.id, typeof b.reason === "string" && b.reason.trim() ? b.reason.trim().slice(0, 300) : "Withdrawn by the interviewer", now);
    return r ? json({ ok: true }) : fail("already_withdrawn", 409);
  }
  return fail("not_found", 404);
}

/** 'pending' once the recording is closed and every part from 1 to segments_expected is in. Returns the status. */
async function promote(env: Env, id: number): Promise<string> {
  await env.DB.prepare(
    `UPDATE oral_recordings SET status = 'pending' WHERE id = ?1 AND status = 'uploading' AND segments_expected IS NOT NULL
       AND (SELECT count(*) FROM oral_segments WHERE recording_id = ?1 AND n <= segments_expected) = segments_expected`,
  ).bind(id).run();
  return (await env.DB.prepare("SELECT status FROM oral_recordings WHERE id = ?1").bind(id).first<{ status: string }>())!.status;
}

/** Hide a recording and take its agreement and wiki source down. The audio stays in R2. False when it was already withdrawn. */
export async function withdrawOral(env: Env, id: number, by: string, reason: string, now: number): Promise<boolean> {
  const r = await env.DB.prepare("UPDATE oral_recordings SET status = 'withdrawn' WHERE id = ?1 AND status != 'withdrawn' RETURNING wiki_source_id").bind(id).first<{ wiki_source_id: number | null }>();
  if (!r) return false;
  await withdrawConsent(env, "oral_recording", id, reason, now).run();
  // Already in a language archive: the owner must tell them to take it down (listed in /admin and the owner's daily mail).
  await env.DB.prepare("UPDATE oral_deposits SET takedown_needed_at = ?2 WHERE recording_id = ?1 AND takedown_needed_at IS NULL").bind(id, now).run();
  if (r.wiki_source_id) await withdrawSource(env, r.wiki_source_id, { email: by }, reason, now);
  return true;
}

// ---------------------------------------------------------------------------------------------------- audio

/** One stored part, with byte ranges so a player can seek. */
export async function streamPart(req: Request, env: Env, key: string, cache: string): Promise<Response> {
  const head = await env.AUDIO.head(key);
  if (!head) return fail("not_found", 404);
  const h = { "content-type": head.httpMetadata?.contentType || "audio/webm", "cache-control": cache, "accept-ranges": "bytes", "x-content-type-options": "nosniff" };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") || "");
  if (m && (m[1] || m[2])) {
    const size = head.size;
    const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start > end || start >= size) return new Response(null, { status: 416, headers: { ...h, "content-range": `bytes */${size}` } });
    const o = await env.AUDIO.get(key, { range: { offset: start, length: end - start + 1 } });
    if (!o) return fail("not_found", 404);
    return new Response(o.body, { status: 206, headers: { ...h, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) } });
  }
  const o = await env.AUDIO.get(key);
  return o ? new Response(o.body, { headers: { ...h, "content-length": String(head.size) } }) : fail("not_found", 404);
}

/** /audio/oral/<id>/<n>: only accepted recordings whose elder chose a public listening choice (open or wiki). */
export async function publicOralAudio(req: Request, env: Env, pathname: string): Promise<Response> {
  const m = /^\/audio\/oral\/(\d{1,10})\/(\d{1,3})$/.exec(pathname);
  if (!m) return fail("not_found", 404);
  const r = await env.DB.prepare("SELECT s.r2_key FROM oral_segments s JOIN oral_recordings r ON r.id = s.recording_id WHERE r.id = ?1 AND s.n = ?2 AND r.status = 'accepted' AND r.consent_choice != 'archive'")
    .bind(Number(m[1]), Number(m[2])).first<{ r2_key: string }>();
  return r ? streamPart(req, env, r.r2_key, "public, max-age=3600") : fail("not_found", 404);
}

// ---------------------------------------------------------------------------------------------------- wiki

/** The wiki passages of a recording: the summary, then one per time mark with its label and the transcript that follows it. */
export function oralChunks(r: Rec, durations: number[]): { locator: string | null; text: string }[] {
  const out: { locator: string | null; text: string }[] = [{ locator: null, text: r.summary?.trim() || titleOf(r) }];
  const marks = marksOf(r).filter((m) => m.label !== CONSENT_LABEL);
  const own = marks.map(() => [] as string[]);
  const loose: { ms: number; text: string }[] = [];
  const start = new Map(segmentRanges(durations).map((s) => [s.n, s.startMs]));
  for (const p of partsOf(r)) {
    const at = start.get(p.n) ?? 0;
    let i = marks.reduce((k, m, j) => (m.ms <= at ? j : k), -1);
    if (i < 0 && marks.length) i = 0;
    if (i >= 0) own[i].push(p.text); else loose.push({ ms: at, text: p.text });
  }
  marks.forEach((m, i) => out.push({ locator: fmtTime(m.ms), text: [m.label || "Time mark", ...own[i]].join("\n").slice(0, 4000) }));
  for (const l of loose) out.push({ locator: fmtTime(l.ms), text: l.text.slice(0, 4000) });
  return out;
}

async function publishWiki(env: Env, r: Rec, by: string, now: number): Promise<number> {
  const open = r.consent_choice === "open";
  const s = await env.WIKI.prepare(
    `INSERT INTO kb_sources (kind, title, author, publisher, year, url, language, rights, rights_note, exportable, trust, status, added_by, decided_by, decided_at, created_at, updated_at, media)
     VALUES ('other', ?1, ?2, 'Paite Daily', ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'approved', 'oral', ?10, ?11, ?11, ?11, 'audio') RETURNING id`,
  ).bind(titleOf(r), r.show_name ? r.speaker_name : null, yearOf(r), `/oral/${r.id}`, r.language, open ? "open" : "permission",
    open ? "Oral history shared by the elder under CC BY 4.0" : "Oral history shared by the elder to be heard on the Paite Wiki only", open ? 1 : 0, TRUST.other, by, now).first<{ id: number }>();
  const rows = oralChunks(r, (await SEGS(env, r.id)).map((x) => x.duration_ms));
  const insert = env.WIKI.prepare("INSERT INTO kb_chunks (source_id, ordinal, locator, text, sha256) VALUES (?1, ?2, ?3, ?4, ?5)");
  const stmts = await Promise.all(rows.map(async (c, i) => insert.bind(s!.id, i + 1, c.locator, c.text, await sha256Hex(c.text))));
  for (let i = 0; i < stmts.length; i += 100) await env.WIKI.batch(stmts.slice(i, i + 100));
  return s!.id;
}

// ---------------------------------------------------------------------------------------------------- review

/** /review/api/oral... Null when the path is not an oral path. */
export async function handleOralReview(req: Request, pathname: string, b: Record<string, unknown>, env: Env, email: string, now: number): Promise<Response | null> {
  if (pathname !== "/review/api/oral" && !pathname.startsWith("/review/api/oral/")) return null;
  const me = email.toLowerCase(), owner = isOwner(env, me);
  const own = (id: number) => env.DB.prepare("SELECT 1 AS x FROM oral_recordings r JOIN writers w ON w.id = r.writer_id WHERE r.id = ?1 AND lower(w.email) = ?2").bind(id, me).first();
  if (pathname === "/review/api/oral" && req.method === "GET") {
    const { results } = await env.DB.prepare(
      `SELECT r.* FROM oral_recordings r JOIN writers w ON w.id = r.writer_id WHERE r.status = 'pending' AND (?1 = 1 OR COALESCE(lower(w.email), '') != ?2) ORDER BY r.id LIMIT 20`,
    ).bind(owner ? 1 : 0, me).all<Rec>();
    const items = [];
    for (const r of results) {
      items.push({ id: r.id, interviewer: r.interviewer, speaker: r.speaker_name, showName: !!r.show_name, clan: r.clan, village: r.village, birthYear: r.birth_year, place: r.place, language: r.language, choice: r.consent_choice, recordedAt: r.recorded_at, durationMs: r.duration_ms, marks: marksOf(r), summary: r.summary, transcript: partsOf(r), segments: (await SEGS(env, r.id)).map((s) => ({ n: s.n, bytes: s.bytes, durationMs: s.duration_ms })) });
    }
    return json({ items, waiting: items.length });
  }
  if (pathname === "/review/api/oral/audio" && req.method === "GET") {
    const q = new URL(req.url).searchParams;
    const row = await env.DB.prepare("SELECT r2_key FROM oral_segments WHERE recording_id = ?1 AND n = ?2").bind(Number(q.get("id")), Number(q.get("n"))).first<{ r2_key: string }>();
    return row ? streamPart(req, env, row.r2_key, "private, no-store") : fail("not_found", 404);
  }
  if (req.method !== "POST" || !isId(b.id)) return fail(req.method === "POST" ? "bad_request" : "not_found", req.method === "POST" ? 400 : 404);
  const id = b.id;
  const rec = await env.DB.prepare("SELECT * FROM oral_recordings WHERE id = ?1").bind(id).first<Rec>();
  if (!rec) return fail("not_found", 404);

  if (pathname === "/review/api/oral/edit") {
    const marks = b.marks === undefined ? marksOf(rec) : readMarks(b.marks);
    const parts = b.transcript === undefined ? partsOf(rec) : readTranscript(b.transcript);
    const summary = b.summary === undefined ? rec.summary : optional(b.summary, 1500);
    if (!marks || !parts || summary === undefined) return fail("bad_request");
    const r = await env.DB.prepare("UPDATE oral_recordings SET summary = ?2, marks = ?3, transcript = ?4 WHERE id = ?1 AND status = 'pending'").bind(id, summary, JSON.stringify(marks), parts.length ? JSON.stringify(parts) : null).run();
    return r.meta.changes ? json({ ok: true }) : fail("not_found", 404);
  }
  if (pathname === "/review/api/oral/decide") {
    const blank = b.note === undefined || b.note === null || (typeof b.note === "string" && !b.note.trim());
    const text = blank ? null : cleanText(b.note, 300);
    if (!["accept", "reject"].includes(b.decision as string) || (!blank && !text)) return fail("bad_request");
    if (!owner && (await own(id))) return json({ error: "own_submission", message: "This is your own submission. Another reviewer will check it." }, 409);
    const accept = b.decision === "accept";
    const r = await env.DB.prepare("UPDATE oral_recordings SET status = ?2, reviewed_by = ?3, reviewed_at = ?4, review_note = ?5 WHERE id = ?1 AND status = 'pending'").bind(id, accept ? "accepted" : "rejected", me, now, text).run();
    if (!r.meta.changes) return fail("not_found", 404);
    if (accept && rec.consent_choice !== "archive") {
      try {
        const fresh = (await env.DB.prepare("SELECT * FROM oral_recordings WHERE id = ?1").bind(id).first<Rec>())!;
        await env.DB.prepare("UPDATE oral_recordings SET wiki_source_id = ?2 WHERE id = ?1").bind(id, await publishWiki(env, fresh, me, now)).run();
      } catch (e) {
        await env.DB.prepare("UPDATE oral_recordings SET status = 'pending', reviewed_by = NULL, reviewed_at = NULL, review_note = NULL WHERE id = ?1").bind(id).run();
        throw e;
      }
    }
    return json({ ok: true });
  }
  // Undo puts it back in the queue (and takes its wiki source down). Only its reviewer, or the owner.
  if (pathname === "/review/api/oral/undo") {
    const r = await env.DB.prepare("UPDATE oral_recordings SET status = 'pending', reviewed_by = NULL, reviewed_at = NULL, review_note = NULL, wiki_source_id = NULL WHERE id = ?1 AND status IN ('accepted', 'rejected') AND (lower(reviewed_by) = ?2 OR ?3 = 1)").bind(id, me, owner ? 1 : 0).run();
    if (!r.meta.changes) return fail("nothing_to_undo", 404);
    if (rec.wiki_source_id) await withdrawSource(env, rec.wiki_source_id, { email: me }, "Review undone", now);
    return json({ ok: true });
  }
  if (pathname === "/review/api/oral/withdraw") {
    if (!owner) return fail("forbidden", 403);
    return (await withdrawOral(env, id, me, typeof b.reason === "string" && b.reason.trim() ? b.reason.trim().slice(0, 300) : "Withdrawn by the owner", now)) ? json({ ok: true }) : fail("already_withdrawn", 409);
  }
  return fail("not_found", 404);
}

// ---------------------------------------------------------------------------------------------------- public page

const html = (s: string) => new Response(s, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=300" } });

/** /oral/<id>: accepted recordings whose elder chose to be heard in public (open or wiki). Null otherwise. */
export async function renderOralPage(env: Env, id: number): Promise<Response | null> {
  const r = await env.DB.prepare("SELECT * FROM oral_recordings WHERE id = ?1 AND status = 'accepted' AND consent_choice != 'archive'").bind(id).first<Rec>();
  if (!r) return null;
  const segs = await SEGS(env, id);
  const title = titleOf(r);
  const data = JSON.stringify({ segs: segs.map((s) => ({ n: s.n, ms: s.duration_ms, url: `/audio/oral/${id}/${s.n}` })) });
  const links = env.WIKI_PUBLIC === "1" ? await entityResolver(env) : () => null;
  const row = (k: string, v: string | null, type?: string) => { const u = v && type ? links(type, esc(v).toLowerCase()) : null; return v ? `<dt>${k}</dt><dd>${u ? `<a href="${u}">${esc(v)}</a>` : esc(v)}</dd>` : ""; };
  const named = !!(r.show_name && r.speaker_name);
  const day = new Date(r.recorded_at).toISOString().slice(0, 10);
  const marks = marksOf(r).filter((m) => m.label !== CONSENT_LABEL || m.ms > 0);
  const sid = r.wiki_source_id ? pwId("S", r.wiki_source_id) : null;
  const parts = partsOf(r);
  const cite = `${speakerOf(r)}. Oral history${r.place ? `, recorded at ${r.place}` : ""}, ${day}. Recorded by ${r.interviewer}. Paite Daily, ${SITE}/oral/${id}${sid ? ` (${sid})` : ""}.`;
  const lic = r.consent_choice === "open" ? 'Shared under <a href="https://creativecommons.org/licenses/by/4.0/" rel="noopener">CC BY 4.0</a>.' : "Shared by the elder to be heard here on Paite Daily. It is not in any dataset.";
  return html(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)} · Paite Daily</title>
<meta name="theme-color" content="#f5f1e8">
<meta name="description" content="${esc(`${title}: a recording on Paite Daily.`)}">
<link rel="canonical" href="${SITE}/oral/${id}">
<link rel="icon" href="/favicon.ico" sizes="32x32">
<script>document.documentElement.className="js"</script>
<link rel="stylesheet" href="/style.css">
<script src="/theme.js"></script>
<link rel="stylesheet" href="/desktop.css" media="(min-width: 1024px)">
<link rel="stylesheet" href="/reader.css?v=234">
<style>.oral{max-width:42rem;margin:0 auto;padding:16px;display:grid;gap:14px}.oral audio{width:100%}.oral dl{display:grid;grid-template-columns:auto 1fr;gap:4px 14px;margin:0}.oral dt{color:var(--muted)}.oral dd{margin:0}.oral ol{list-style:none;margin:0;padding:0;display:grid;gap:6px}.oral a.t{display:inline-flex;min-height:44px;align-items:center;gap:10px}.oral blockquote{margin:0;white-space:pre-wrap}</style>
</head>
<body class="cp blue books">
${dtop("")}
<header class="hero"><div class="hero-nav"><a class="back" href="/wiki"><span aria-hidden="true">&larr;</span> Paite Wiki</a></div><h1>${esc(title)}</h1><p>Oral history</p></header>
<main class="oral" id="oral" data-oral="${esc(data)}">
<audio id="oral-audio" controls preload="none"></audio>
<p id="oral-where" class="meta" aria-live="polite"></p>
<dl>${row("Speaker", named ? r.speaker_name : speakerOf(r))}${row("Clan", named ? r.clan : null, "clan")}${row("Village", r.village, "place")}${row("Born", named ? r.birth_year : null)}${row("Recorded at", r.place)}${row("Recorded on", day)}${row("Recorded by", r.interviewer)}${row("Language", ({ pck: "Paite", en: "English", mixed: "Paite and English" } as Record<string, string>)[r.language] ?? r.language)}${sid ? row("Wiki ID", sid) : ""}</dl>
${r.summary ? `<h2>About this recording</h2><p>${esc(hideContacts(r.summary))}</p>` : ""}
${marks.length ? `<h2>Time marks</h2><ol>${marks.map((m) => `<li><a class="t" href="#t=${Math.floor(m.ms / 1000)}" data-t="${Math.floor(m.ms / 1000)}"><b>${fmtTime(m.ms)}</b> ${esc(hideContacts(m.label) || "Time mark")}</a></li>`).join("")}</ol>` : ""}
${parts.length ? `<h2>Transcript</h2>${parts.map((p) => `<blockquote lang="pck">${esc(hideContacts(p.text))}</blockquote>`).join("")}` : ""}
<p class="meta">${lic}</p>
<h2>Cite this recording</h2>
<p><input type="text" readonly value="${esc(cite)}" style="width:100%" aria-label="Citation" onfocus="this.select()"></p>
</main>
${FOOTER}
<script type="module" src="/record/play.js"></script>
</body></html>`);
}

// ---------------------------------------------------------------------------------------------------- dataset

/** oral/recordings.jsonl: accepted, open-dataset recordings only. Details, marks, summary, transcript and audio URLs; no audio bytes. */
export async function oralManifest(env: Env): Promise<string> {
  const { results } = await env.DB.prepare("SELECT * FROM oral_recordings WHERE status = 'accepted' AND consent_choice = 'open' ORDER BY id").all<Rec>();
  const lines: string[] = [];
  for (const r of results) {
    const named = !!(r.show_name && r.speaker_name);
    lines.push(JSON.stringify({
      id: `oral:${r.id}`, url: `${SITE}/oral/${r.id}`, speaker: speakerOf(r), clan: named ? r.clan : null, village: r.village, birth_year: named ? r.birth_year : null,
      place: r.place, language: r.language, recorded_at: new Date(r.recorded_at).toISOString().slice(0, 10), interviewer: r.interviewer,
      duration_ms: r.duration_ms, licence: "CC-BY-4.0",
      segments: (await SEGS(env, r.id)).map((s) => ({ n: s.n, duration_ms: s.duration_ms, audio: `${SITE}/audio/oral/${r.id}/${s.n}` })),
      marks: marksOf(r).map((m) => ({ ms: m.ms, label: hideContacts(m.label) })),
      summary: r.summary && hideContacts(r.summary),
      transcript: partsOf(r).map((p) => ({ n: p.n, text: hideContacts(p.text) })),
    }));
  }
  return lines.length ? lines.join("\n") + "\n" : "";
}

/** Nightly: write oral/recordings.jsonl to the dataset repo when it changed. Null when nothing was ever shared that way. */
export async function exportOral(env: Env, fetcher: typeof fetch): Promise<{ recordings: number } | null> {
  const ever = await env.DB.prepare("SELECT 1 AS x FROM oral_recordings WHERE consent_choice = 'open' AND status IN ('accepted', 'withdrawn') LIMIT 1").first();
  if (!ever) return null;
  const content = await oralManifest(env);
  const b64 = toBase64Utf8(content);
  const url = `https://api.github.com/repos/${env.CORPUS_REPO}/contents/oral/recordings.jsonl`;
  const head = { authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: "application/vnd.github+json", "user-agent": "paite-daily" };
  const cur = await fetcher(`${url}?ref=${encodeURIComponent(env.CORPUS_BRANCH)}`, { headers: head, signal: AbortSignal.timeout(15_000) });
  if (!cur.ok && cur.status !== 404) throw new Error(`GitHub GET oral/recordings.jsonl ${cur.status}`);
  const old = cur.ok ? ((await cur.json()) as { sha?: string; content?: string }) : {};
  if ((old.content ?? "").replace(/\s/g, "") === b64 || (!cur.ok && !content)) return null;
  const res = await fetcher(url, { method: "PUT", headers: { ...head, "content-type": "application/json" }, body: JSON.stringify({ message: "oral: update recordings.jsonl", content: b64, branch: env.CORPUS_BRANCH, sha: old.sha }), signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`GitHub PUT oral/recordings.jsonl ${res.status}`);
  return { recordings: content ? content.trim().split("\n").length : 0 };
}
