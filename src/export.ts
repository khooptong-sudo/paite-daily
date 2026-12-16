import { publicReviewerNames } from "./access";
import { audioPath, bytesToBase64, manifestText, PUBLISHED_CLIPS, type Clip } from "./audiomanifest";
import { runBackup, runWikiBackup } from "./backup";
import { exportCollections } from "./collections";
import { runDigest } from "./digest";
import { runSwh } from "./archives";
import { exportOral } from "./oral";
import { exportElder } from "./elder";
import { exportAttempts } from "./attempts";
import { exportEntities } from "./kbentity";
import { syncDictionarySources } from "./kbsite";
import { runVisitorRollup } from "./visitors";
import { getContributors, renderMarkdown } from "./contributors";
import { glossaryJson, getGlossary, runGlossary } from "./glossary";
import { runReverse } from "./reverse";
import { normaliseEnglish } from "./text";
import type { Env } from "./types";
import { hideContacts } from "./privacy";
import { prepareSnapshot } from "./snapshot";
import { runStateReport } from "./stateofpaite";

export function toBase64Utf8(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

type Row = {
  review_id: number; sentence_id: number; english: string; direction: string; paite_prompt: string | null; final_paite: string; register: string;
  reviewer_email: string; created_at: string; contributor_name: string | null; explanation: string | null; licence: string | null;
};

const ghHeaders = (env: Env) => ({
  authorization: `Bearer ${env.GITHUB_TOKEN}`,
  accept: "application/vnd.github+json",
  "user-agent": "paite-daily",
});

// Build the file for reviews first..last and PUT it. Marks the exports row done only when GitHub holds the file.
async function putRange(env: Env, fetcher: typeof fetch, exportId: number, first: number, last: number): Promise<{ n: number; path: string }> {
  const path = `community/verified-${first}-${last}.jsonl`;
  const { results } = await env.DB.prepare(
    `SELECT r.id AS review_id, s.id AS sentence_id, s.english, s.direction, s.paite_prompt, r.final_paite, r.register, r.reviewer_email, r.created_at,
            a.contributor_name, a.explanation, a.licence
     FROM reviews r
     JOIN sentences s ON s.id = r.sentence_id
     LEFT JOIN answers a ON a.id = r.accepted_answer_id
     WHERE r.id BETWEEN ?1 AND ?2 AND r.decision = 'accept' AND r.undone_at IS NULL
     ORDER BY r.id`,
  ).bind(first, last).all<Row>();
  if (results.length === 0) {
    await env.DB.prepare("UPDATE exports SET done = 1 WHERE id = ?1").bind(exportId).run();
    return { n: 0, path };
  }

  // one query per 50 sentences for the also-correct answers
  const also = new Map<number, { paite: string; licence: string }[]>();
  const sids = [...new Set(results.map((r) => r.sentence_id))];
  for (let i = 0; i < sids.length; i += 50) {
    const chunk = sids.slice(i, i + 50);
    const rows = await env.DB.prepare(
      `SELECT sentence_id, paite, licence FROM answers WHERE status = 'also_correct' AND sentence_id IN (${chunk.map((_, j) => `?${j + 1}`).join(",")}) ORDER BY id`,
    ).bind(...chunk).all<{ sentence_id: number; paite: string; licence: string | null }>();
    for (const x of rows.results) also.set(x.sentence_id, [...(also.get(x.sentence_id) ?? []), { paite: x.paite, licence: x.licence ?? "CC-BY-4.0" }]);
  }
  // pai2en: paite is the prompt, english is the contributor's (reviewed) answer, original_english is the round-trip source.
  const name = await publicReviewerNames(env);
  const lines = results.map((row) => JSON.stringify({
    id: `community:${row.sentence_id}`,
    direction: row.direction,
    ...(row.direction === "pai2en"
      ? { english: hideContacts(row.final_paite), paite: row.paite_prompt && hideContacts(row.paite_prompt), original_english: hideContacts(row.english) }
      : { english: hideContacts(row.english), paite: hideContacts(row.final_paite) }),
    register: row.register,
    contributor: row.contributor_name ?? "",
    // The dataset field reads "Reviewer" for an email nobody can name (the page phrase is "a reviewer").
    verified_by: ((n) => (n && n !== "a reviewer" ? n : "Reviewer"))(name(row.reviewer_email)),
    verified_at: row.created_at,
    // What the contributor agreed to when they sent it (migration 0031). CC BY when unknown, since it waives the least.
    licence: row.licence ?? "CC-BY-4.0",
    // Only variants under the line's own licence; every variant with its licence is in `variants`.
    also_correct: (also.get(row.sentence_id) ?? []).filter((x) => x.licence === (row.licence ?? "CC-BY-4.0")).map((x) => hideContacts(x.paite)),
    // each variant under its own contributor's licence; top-level `licence` is the accepted text's
    variants: (also.get(row.sentence_id) ?? []).map((x) => ({ ...x, paite: hideContacts(x.paite) })),
    explanation: row.explanation && hideContacts(row.explanation),
  }));

  const url = `https://api.github.com/repos/${env.CORPUS_REPO}/contents/${path}`;
  const content = toBase64Utf8(lines.join("\n") + "\n");
  const put = (sha?: string) => fetcher(url, {
    method: "PUT",
    headers: { ...ghHeaders(env), "content-type": "application/json" },
    body: JSON.stringify({
      message: sha
        ? `community: corrected reviews ${first}-${last}`
        : `community: ${results.length} verified sentences (reviews ${first}-${last})`,
      content,
      branch: env.CORPUS_BRANCH,
      ...(sha ? { sha } : {}),
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const res = await put();
  if (!res.ok) {
    // 422 can mean "file exists": an earlier run saved it, or a reviewer corrected a published line
    // (/review/mine reopens the range). Trust it only if the file can be read back; rewrite it when it differs.
    if (res.status !== 422) throw new Error(`GitHub PUT ${res.status}`);
    const check = await fetcher(`${url}?ref=${encodeURIComponent(env.CORPUS_BRANCH)}`, { headers: ghHeaders(env), signal: AbortSignal.timeout(15_000) });
    if (check.status !== 200) throw new Error("GitHub PUT 422");
    const held = await check.json().catch(() => null) as { sha?: string; content?: string } | null;
    if (held?.sha && typeof held.content === "string" && held.content.replace(/\s/g, "") !== content) {
      const again = await put(held.sha);
      if (!again.ok) throw new Error(`GitHub PUT ${again.status}`);
    }
  }
  await env.DB.prepare("UPDATE exports SET done = 1 WHERE id = ?1").bind(exportId).run();
  return { n: results.length, path };
}

// The contents API commits one file per call, so CONTRIBUTORS.md is a second commit right after the data. Never fails the export.
async function putContributors(env: Env, fetcher: typeof fetch): Promise<void> {
  try {
    const url = `https://api.github.com/repos/${env.CORPUS_REPO}/contents/CONTRIBUTORS.md`;
    const cur = await fetcher(`${url}?ref=${encodeURIComponent(env.CORPUS_BRANCH)}`, { headers: ghHeaders(env), signal: AbortSignal.timeout(15_000) });
    const sha = cur.ok ? ((await cur.json()) as { sha?: string }).sha : undefined;
    const res = await fetcher(url, {
      method: "PUT",
      headers: { ...ghHeaders(env), "content-type": "application/json" },
      body: JSON.stringify({ message: "community: update CONTRIBUTORS.md", content: toBase64Utf8(renderMarkdown(await getContributors(env))), branch: env.CORPUS_BRANCH, sha }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) console.error("CONTRIBUTORS.md PUT", res.status);
  } catch (e) {
    console.error("CONTRIBUTORS.md", e);
  }
}

// glossary.json: a second commit like CONTRIBUTORS.md. Skips the PUT when the file is unchanged. Throws on failure so the job is logged.
export async function putGlossary(env: Env, fetcher: typeof fetch): Promise<boolean> {
  const entries = await getGlossary(env);
  const content = toBase64Utf8(glossaryJson(entries));
  const url = `https://api.github.com/repos/${env.CORPUS_REPO}/contents/glossary.json`;
  const cur = await fetcher(`${url}?ref=${encodeURIComponent(env.CORPUS_BRANCH)}`, { headers: ghHeaders(env), signal: AbortSignal.timeout(15_000) });
  if (!entries.length && !cur.ok) return false;
  const old = cur.ok ? ((await cur.json()) as { sha?: string; content?: string }) : {};
  if ((old.content ?? "").replace(/\s/g, "") === content) return false;
  const res = await fetcher(url, {
    method: "PUT",
    headers: { ...ghHeaders(env), "content-type": "application/json" },
    body: JSON.stringify({ message: "community: update glossary.json", content, branch: env.CORPUS_BRANCH, sha: old.sha }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`glossary.json PUT ${res.status}`);
  return true;
}

// Voice clips to audio/ in the dataset repo, then audio/recordings.jsonl. One commit per file (contents API), so at most
// `limit` clips go up per night. A clip that was undone or rejected after it went up is taken down again.
export async function exportRecordings(env: Env, fetcher: typeof fetch, limit = 10): Promise<{ uploaded: number; removed: number; manifest: boolean; skipped?: number[] } | null> {
  const base = `https://api.github.com/repos/${env.CORPUS_REPO}/contents/`;
  const ref = `?ref=${encodeURIComponent(env.CORPUS_BRANCH)}`;
  const put = (path: string, content: string, message: string, sha?: string) => fetcher(base + path, {
    method: "PUT",
    headers: { ...ghHeaders(env), "content-type": "application/json" },
    body: JSON.stringify({ message, content, branch: env.CORPUS_BRANCH, sha }),
    signal: AbortSignal.timeout(20_000),
  });

  const { results: gone } = await env.DB.prepare(
    `SELECT id, mime FROM recordings WHERE exported_at IS NOT NULL AND id NOT IN (SELECT id FROM (${PUBLISHED_CLIPS})) ORDER BY id LIMIT ?1`,
  ).bind(limit).all<{ id: number; mime: string }>();
  for (const g of gone) {
    const path = audioPath(g.id, g.mime);
    const cur = await fetcher(base + path + ref, { headers: ghHeaders(env), signal: AbortSignal.timeout(15_000) });
    if (cur.ok) {
      const { sha } = (await cur.json()) as { sha: string };
      const del = await fetcher(base + path, {
        method: "DELETE",
        headers: { ...ghHeaders(env), "content-type": "application/json" },
        body: JSON.stringify({ message: `audio: take down clip ${g.id}`, sha, branch: env.CORPUS_BRANCH }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!del.ok) throw new Error(`GitHub DELETE ${path} ${del.status}`);
    } else if (cur.status !== 404) throw new Error(`GitHub GET ${path} ${cur.status}`);
    await env.DB.prepare("UPDATE recordings SET exported_at = NULL WHERE id = ?1").bind(g.id).run();
  }

  const { results: todo } = await env.DB.prepare(`SELECT * FROM (${PUBLISHED_CLIPS}) WHERE exported_at IS NULL ORDER BY id LIMIT ?1`).bind(limit).all<Clip>();
  const skipped: number[] = [];
  for (const c of todo) {
    const obj = await env.AUDIO.get(c.r2_key);
    if (!obj) { console.error(`audio clip ${c.id}: R2 ${c.r2_key} missing, skipped`); skipped.push(c.id); continue; }
    const path = audioPath(c.id, c.mime);
    const res = await put(path, bytesToBase64(new Uint8Array(await obj.arrayBuffer())), `audio: clip ${c.id} (${c.duration_ms} ms, ${c.consent})`);
    if (!res.ok) {
      // 422: the file is already there (an earlier run saved it but did not mark it). Trust it only if it reads back.
      if (res.status !== 422) throw new Error(`GitHub PUT ${path} ${res.status}`);
      const check = await fetcher(base + path + ref, { headers: ghHeaders(env), signal: AbortSignal.timeout(15_000) });
      if (check.status !== 200) throw new Error(`GitHub PUT ${path} 422`);
    }
    await env.DB.prepare("UPDATE recordings SET exported_at = datetime('now') WHERE id = ?1").bind(c.id).run();
  }

  const { results: live } = await env.DB.prepare(`SELECT * FROM (${PUBLISHED_CLIPS}) WHERE exported_at IS NOT NULL ORDER BY id`).all<Clip>();
  if (!live.length && !todo.length && !gone.length) return null; // nothing published, nothing to check
  const name = await publicReviewerNames(env);
  const content = toBase64Utf8(manifestText(live, (e) => name(e) ?? "Reviewer"));
  const mpath = "audio/recordings.jsonl";
  const cur = await fetcher(base + mpath + ref, { headers: ghHeaders(env), signal: AbortSignal.timeout(15_000) });
  if (!cur.ok && cur.status !== 404) throw new Error(`GitHub GET ${mpath} ${cur.status}`);
  const old = cur.ok ? ((await cur.json()) as { sha?: string; content?: string }) : {};
  let manifest = false;
  if ((live.length || cur.ok) && (old.content ?? "").replace(/\s/g, "") !== content) {
    const res = await put(mpath, content, `audio: update recordings.jsonl (${live.length} clips)`, old.sha);
    if (!res.ok) throw new Error(`GitHub PUT ${mpath} ${res.status}`);
    manifest = true;
  }
  return todo.length || gone.length || manifest ? { uploaded: todo.length - skipped.length, removed: gone.length, manifest, ...(skipped.length ? { skipped } : {}) } : null;
}

export async function exportVerified(env: Env, fetcher: typeof fetch): Promise<{ exported: number; path: string | null }> {
  const r = await exportRanges(env, fetcher);
  if (r.exported > 0) await putContributors(env, fetcher);
  return r;
}

async function exportRanges(env: Env, fetcher: typeof fetch): Promise<{ exported: number; path: string | null }> {
  let exported = 0;
  let path: string | null = null;
  // First finish every reserved range that GitHub may not hold yet.
  const pending = await env.DB.prepare("SELECT id, first_review_id, last_review_id FROM exports WHERE done = 0 ORDER BY id")
    .all<{ id: number; first_review_id: number; last_review_id: number }>();
  for (const p of pending.results) {
    const r = await putRange(env, fetcher, p.id, p.first_review_id, p.last_review_id);
    exported += r.n;
    if (r.n) path = r.path;
  }

  const last = (await env.DB.prepare("SELECT COALESCE(MAX(last_review_id), 0) AS n FROM exports").first<{ n: number }>())!.n;
  const range = await env.DB.prepare(
    "SELECT MIN(id) AS first, MAX(id) AS last FROM reviews WHERE id > ?1 AND decision = 'accept' AND undone_at IS NULL",
  ).bind(last).first<{ first: number | null; last: number | null }>();
  if (range?.first == null || range.last == null) return { exported, path };

  // Reserve the range BEFORE the PUT so a crash can never publish these reviews under a second path.
  // A tiny race remains: an undo between the SELECT above and this INSERT can still land. Out of scope.
  const { first, last: lastId } = range;
  const row = await env.DB.prepare("INSERT INTO exports (first_review_id, last_review_id, path, done) VALUES (?1, ?2, ?3, 0) RETURNING id")
    .bind(first, lastId, `community/verified-${first}-${lastId}.jsonl`).first<{ id: number }>();
  const r = await putRange(env, fetcher, row!.id, first, lastId);
  return { exported: exported + r.n, path: r.path };
}

export async function retireOwnerTranslations(env: Env, fetcher: typeof fetch): Promise<number> {
  const url = `https://raw.githubusercontent.com/${env.CORPUS_REPO}/${env.CORPUS_BRANCH}/corrections.json`;
  const res = await fetcher(url, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`corrections.json ${res.status}`);
  const data = (await res.json()) as { corrections: { english: string; status: string }[] };
  const keys = [...new Set(data.corrections.filter((c) => c.status === "verified").map((c) => normaliseEnglish(c.english)))];
  let retired = 0;
  for (let i = 0; i < keys.length; i += 50) {
    const chunk = keys.slice(i, i + 50);
    const r = await env.DB.prepare(
      `UPDATE sentences SET status = 'retired'
       WHERE status = 'open' AND answer_count = 0 AND english_key IN (${chunk.map((_, j) => `?${j + 1}`).join(",")})`,
    ).bind(...chunk).run();
    retired += r.meta.changes;
  }
  return retired;
}

export async function logged(env: Env, job: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    const result = await fn();
    if (result === null) return; // nothing ran, no row
    await env.DB.prepare("INSERT INTO job_runs (job, ok, detail) VALUES (?1, 1, ?2)").bind(job, JSON.stringify(result)).run();
  } catch (e) {
    console.error(job, e);
    try {
      await env.DB.prepare("INSERT INTO job_runs (job, ok, detail) VALUES (?1, 0, ?2)").bind(job, String(e)).run();
    } catch (e2) {
      console.error(job, "failure row insert", e2);
    }
    await alertIfSecondFailure(env, job);
  }
}

// Jobs whose two most recent runs both failed.
export async function failingJobs(db: D1Database): Promise<{ job: string; lastDetail: string; lastAt: string }[]> {
  const { results } = await db.prepare(
    `SELECT job, ok, detail, created_at FROM (
       SELECT job, ok, detail, created_at, ROW_NUMBER() OVER (PARTITION BY job ORDER BY id DESC) AS rn FROM job_runs
     ) WHERE rn <= 2 ORDER BY job, rn`,
  ).all<{ job: string; ok: number; detail: string | null; created_at: string }>();
  const out: { job: string; lastDetail: string; lastAt: string }[] = [];
  for (let i = 0; i + 1 < results.length; i++) {
    const [a, b] = [results[i], results[i + 1]];
    if (a.job === b.job && a.ok === 0 && b.ok === 0) out.push({ job: a.job, lastDetail: (a.detail ?? "").slice(0, 200), lastAt: a.created_at });
  }
  return out;
}

// One email per failure streak: sent on the 2nd consecutive failure only. Never throws.
async function alertIfSecondFailure(env: Env, job: string): Promise<void> {
  try {
    const to = (env.OWNER_EMAIL ?? "").split(",").map((o) => o.trim()).filter(Boolean);
    if (!env.ALERT_EMAIL || to.length === 0) return;
    const { results } = await env.DB.prepare("SELECT ok, detail, created_at FROM job_runs WHERE job = ?1 ORDER BY id DESC LIMIT 3")
      .bind(job).all<{ ok: number; detail: string | null; created_at: string }>();
    if (results.length < 2 || results[0].ok !== 0 || results[1].ok !== 0 || results[2]?.ok === 0) return;
    await env.ALERT_EMAIL.send({
      from: "alerts@alerts.lamkalabs.com",
      to,
      subject: `Paite Daily: ${job} failed twice`,
      text: `Job: ${job}
Time: ${results[0].created_at}
Detail: ${(results[0].detail ?? "").slice(0, 200)}

https://paite.lamkalabs.com/review`,
    });
  } catch (e) {
    console.error("alert email", e);
  }
}

// Backup jobs that must leave a job_runs row every night. A cron that never fires, or a
// nightly chain cut off before it reaches them, writes no row, so the failure alert above
// never sees it. Offsite also writes no row when a B2 setting is missing.
export const NIGHTLY_BACKUP_JOBS = ["backup", "wiki_backup", "offsite"] as const;

// Run once a day, after the 03:00 and 03:30 UTC crons should have finished. For each backup
// job with no row since 00:00 UTC today, writes a failed row (so the /review banner shows it)
// and sends one email naming all of them. Repeats each day the job stays missing.
export async function checkMissedBackups(env: Env, now: number): Promise<{ missing: string[] } | null> {
  const since = new Date(now).toISOString().slice(0, 10) + " 00:00:00";
  const { results } = await env.DB.prepare(
    `SELECT DISTINCT job FROM job_runs WHERE created_at >= ?1 AND job IN (${NIGHTLY_BACKUP_JOBS.map((_, i) => `?${i + 2}`).join(",")})`,
  ).bind(since, ...NIGHTLY_BACKUP_JOBS).all<{ job: string }>();
  const ran = new Set(results.map((r) => r.job));
  const missing = NIGHTLY_BACKUP_JOBS.filter((j) => !ran.has(j));
  if (missing.length === 0) return null;
  const detail = `did not run: no result since ${since} UTC`;
  // Stamp the row with the run's own clock (not the database's), so a check for a given day only
  // ever sees rows from that day's runs.
  const at = new Date(now).toISOString().slice(0, 19).replace("T", " ");
  for (const job of missing) {
    await env.DB.prepare("INSERT INTO job_runs (job, ok, detail, created_at) VALUES (?1, 0, ?2, ?3)").bind(job, detail, at).run();
  }
  try {
    const to = (env.OWNER_EMAIL ?? "").split(",").map((o) => o.trim()).filter(Boolean);
    if (env.ALERT_EMAIL && to.length > 0) {
      await env.ALERT_EMAIL.send({
        from: "alerts@alerts.lamkalabs.com",
        to,
        subject: `Paite Daily: ${missing.join(", ")} did not run`,
        text: `No result was recorded today (since ${since} UTC) for: ${missing.join(", ")}.
The nightly cron may not have fired, may have stopped before reaching the backup, or (offsite) a B2 setting may be missing.

https://paite.lamkalabs.com/review`,
      });
    }
  } catch (e) {
    console.error("missed backup email", e);
  }
  return { missing };
}

export async function runNightly(env: Env, fetcher: typeof fetch, now = Date.now()): Promise<void> {
  await logged(env, "export", () => exportVerified(env, fetcher));
  await logged(env, "audio", () => exportRecordings(env, fetcher));
  await logged(env, "oral", () => exportOral(env, fetcher));
  await logged(env, "elder", () => exportElder(env, fetcher));
  await logged(env, "attempts", () => exportAttempts(env, fetcher));
  await logged(env, "wiki_entities", () => exportEntities(env, fetcher));
  // wiki/ and books/: exportable sources only, rebuilt each night, committed only when a file changed
  await logged(env, "collections", () => exportCollections(env, fetcher));
  await logged(env, "retire_owner", () => retireOwnerTranslations(env, fetcher));
  await logged(env, "reverse", () => runReverse(env));
  await logged(env, "glossary", async () => {
    const r = await runGlossary(env, fetcher);
    const published = await putGlossary(env, fetcher);
    return r || published ? { ...r, published } : null;
  });
  await logged(env, "digest", () => runDigest(env));
  await logged(env, "backup", () => runBackup(env, Date.now()));
  await logged(env, "wiki_backup", () => runWikiBackup(env, Date.now()));
  await logged(env, "wiki_dictionary", () => syncDictionarySources(env, Date.now()));
  await logged(env, "visitors", () => runVisitorRollup(env, Date.now()));
  await logged(env, "swh", () => runSwh(env, fetcher, now));
  // State of Paite: rebuild this year's draft once a day; on 1 January publish the year just ended.
  await logged(env, "state_report", () => runStateReport(env, now));
  // 1 January UTC: prepare the year's DRAFT release (never published here). No row on other days.
  await logged(env, "snapshot", async () => {
    if (new Date(now).getUTCMonth() !== 0 || new Date(now).getUTCDate() !== 1) return null;
    const r = await prepareSnapshot(env, fetcher, "yearly", now);
    if (!r.ok) throw new Error(`snapshot checks failed: ${r.problems.length} problem(s), first: ${r.problems[0]?.file} ${r.problems[0]?.detail}`);
    return { version: r.version, commit: r.commit, draft: r.draftUrl };
  });
  await logged(env, "prune", async () => {
    const j = await env.DB.prepare("DELETE FROM job_runs WHERE created_at < datetime('now', '-90 days')").run();
    const e = await env.DB.prepare("DELETE FROM errors WHERE at < datetime('now', '-30 days')").run();
    return j.meta.changes || e.meta.changes ? { job_runs: j.meta.changes, errors: e.meta.changes } : null;
  });
}
