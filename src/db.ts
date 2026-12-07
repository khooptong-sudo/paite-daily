import { CC_BY, recordConsent, TERMS } from "./consent";
import { coveredWords, gapScore } from "./gaps";

type Next = { id: number; english: string; direction?: "pai2en" };

// Every 5th card of a phone is a reverse (pai2en) prompt when one is free for it; otherwise, and when the other direction is empty, serve what exists.
// For a pai2en card, `english` holds the Paite text to translate.
// A forward card is a line a visitor asked the chat for when one is open; otherwise the one of
// up to 40 random open sentences that fills the most gaps:
// common English words with no verified Paite example yet (see gaps.ts).
const SAMPLE = 40;
export async function nextSentence(db: D1Database, phoneId: string, now: number): Promise<Next | null> {
  const forward = async () => {
    const { results } = await db.prepare(
      `SELECT s.id, s.english, s.source FROM sentences s
       WHERE s.status = 'open' AND s.answer_count < 2 AND s.direction = 'en2pai'
         AND NOT EXISTS (SELECT 1 FROM seen WHERE seen.phone_id = ?1 AND seen.sentence_id = s.id)
         AND NOT EXISTS (SELECT 1 FROM locks WHERE sentence_id = s.id AND expires_at > ?2)
       ORDER BY s.source = 'want' DESC, random() LIMIT ${SAMPLE}`,
    ).bind(phoneId, now).all<Next & { source: string }>();
    // A line a visitor asked the chat for comes first (wants.ts).
    const asked = results.find((s) => s.source === "want");
    if (asked) return { id: asked.id, english: asked.english };
    if (results.length < 2) return results[0] ? { id: results[0].id, english: results[0].english } : null;
    const covered = await coveredWords(db, now);
    let best = results[0], top = -1;
    for (const s of results) { const g = gapScore(s.english, covered); if (g > top) { best = s; top = g; } }
    return { id: best.id, english: best.english };
  };
  const reverse = () => db
    .prepare(
      `SELECT s.id, s.paite_prompt AS english, 'pai2en' AS direction FROM sentences s
       WHERE s.status = 'open' AND s.answer_count < 2 AND s.direction = 'pai2en'
         AND NOT EXISTS (SELECT 1 FROM seen WHERE seen.phone_id = ?1 AND seen.sentence_id = s.id)
         AND NOT EXISTS (SELECT 1 FROM locks WHERE sentence_id = s.id AND expires_at > ?2)
         AND NOT EXISTS (SELECT 1 FROM answers a JOIN seen sn ON sn.sentence_id = a.sentence_id AND sn.phone_id = ?1 WHERE a.id = s.source_answer_id)
       ORDER BY random() LIMIT 1`,
    )
    .bind(phoneId, now)
    .first<Next>();
  const n = (await db.prepare("SELECT count(*) AS n FROM seen WHERE phone_id = ?1").bind(phoneId).first<{ n: number }>())?.n ?? 0;
  for (const pick of n % 5 === 4 ? [reverse, forward] : [forward, reverse]) {
    const s = await pick();
    if (s) return s;
  }
  return null;
}

/**
 * Ask a relative: the exact sentence a contributor shared (/?s=<id>), when this phone may
 * still answer it (open, a slot free, not seen, not locked by someone else). Null otherwise,
 * and the page falls back to the usual next sentence.
 */
export async function sharedSentence(db: D1Database, phoneId: string, id: number, now: number): Promise<Next | null> {
  return db.prepare(
    `SELECT s.id, CASE WHEN s.direction = 'pai2en' THEN s.paite_prompt ELSE s.english END AS english,
            CASE WHEN s.direction = 'pai2en' THEN 'pai2en' END AS direction
     FROM sentences s
     WHERE s.id = ?3 AND s.status = 'open' AND s.answer_count < 2
       AND NOT EXISTS (SELECT 1 FROM seen WHERE seen.phone_id = ?1 AND seen.sentence_id = s.id)
       AND NOT EXISTS (SELECT 1 FROM locks WHERE sentence_id = s.id AND expires_at > ?2)
       AND NOT EXISTS (SELECT 1 FROM answers a JOIN seen sn ON sn.sentence_id = a.sentence_id AND sn.phone_id = ?1 WHERE a.id = s.source_answer_id)`,
  ).bind(phoneId, now, id).first<Next>().then((r) => (r ? (r.direction ? r : { id: r.id, english: r.english }) : null));
}

export async function skipSentence(db: D1Database, phoneId: string, sentenceId: number): Promise<void> {
  await db.prepare("INSERT OR IGNORE INTO seen (phone_id, sentence_id, action) SELECT ?1, id, 'skipped' FROM sentences WHERE id = ?2").bind(phoneId, sentenceId).run();
}

export type Register = "spoken" | "written" | "both";

export async function answersInLastMinute(db: D1Database, phoneId: string): Promise<number> {
  const r = await db
    .prepare("SELECT count(*) AS n FROM answers WHERE phone_id = ?1 AND created_at > datetime('now', '-60 seconds')")
    .bind(phoneId)
    .first<{ n: number }>();
  return r?.n ?? 0;
}

/**
 * Claims a slot with one conditional UPDATE, so two simultaneous second answers
 * cannot both succeed. Only the winner inserts its answer.
 */
export async function recordAnswer(
  db: D1Database,
  a: { phoneId: string; sentenceId: number; paite: string; register: Register; name: string | null; explanation?: string | null; place?: string | null; writerId?: number | null },
  now: number,
): Promise<"ok" | "closed" | "slow"> {
  const claim = await db
    .prepare(
      `UPDATE sentences
         SET answer_count = answer_count + 1,
             status = CASE WHEN answer_count + 1 >= 2 THEN 'full' ELSE status END
       WHERE id = ?1 AND status = 'open' AND answer_count < 2
         AND NOT EXISTS (SELECT 1 FROM seen WHERE phone_id = ?2 AND sentence_id = ?1)
         AND NOT EXISTS (SELECT 1 FROM locks WHERE sentence_id = ?1 AND expires_at > ?3)
         AND NOT EXISTS (SELECT 1 FROM answers sa JOIN seen sn ON sn.sentence_id = sa.sentence_id AND sn.phone_id = ?2 WHERE sa.id = sentences.source_answer_id)`,
    )
    .bind(a.sentenceId, a.phoneId, now)
    .run();
  if (claim.meta.changes !== 1) return "closed";
  let results: D1Result[] = [];
  try {
    // The 10-a-minute check is inside the insert, so parallel requests cannot all pass it.
    results = await db.batch([
      db.prepare("INSERT INTO answers (sentence_id, paite, register, phone_id, contributor_name, explanation, place, writer_id) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8 WHERE (SELECT count(*) FROM answers WHERE phone_id = ?4 AND created_at > datetime('now', '-60 seconds')) < 10")
        .bind(a.sentenceId, a.paite, a.register, a.phoneId, a.name, a.explanation ?? null, a.place ?? null, a.writerId ?? null),
      recordConsent({ DB: db }, { kind: "answer", who: a.writerId ? "writer:" + a.writerId : "phone:" + a.phoneId, whoName: a.name, licence: CC_BY, terms: TERMS.answer, method: "notice", at: now }),
      db.prepare("INSERT INTO seen (phone_id, sentence_id, action) SELECT ?1, ?2, 'answered' WHERE changes() > 0").bind(a.phoneId, a.sentenceId),
    ]);
  } catch (e) {
    await db
      .prepare("UPDATE sentences SET answer_count = answer_count - 1, status = 'open' WHERE id = ?1 AND status IN ('open', 'full')")
      .bind(a.sentenceId)
      .run()
      .catch((err) => console.error("recordAnswer compensation failed", a.sentenceId, err));
    if (/UNIQUE constraint failed: seen\./.test(String(e))) return "closed"; // same phone raced itself (double tap)
    throw e;
  }
  if (!results[0].meta.changes) {
    await db
      .prepare("UPDATE sentences SET answer_count = answer_count - 1, status = 'open' WHERE id = ?1 AND status IN ('open', 'full')")
      .bind(a.sentenceId)
      .run()
      .catch((err) => console.error("recordAnswer compensation failed", a.sentenceId, err));
    return "slow";
  }
  return "ok";
}

export type FeedbackItem = { reviewId: number; english: string; yours: string; result: "correct" | "fixed" | "other" | "retry"; corrected: string | null; note: string | null; reviewer: string | null; direction?: "pai2en" };

// Latest not-undone review per sentence that covered one of this phone's answers; retired sentences are left out.
export async function feedbackFor(db: D1Database, phoneId: string, after: number): Promise<FeedbackItem[]> {
  const rows = await db
    .prepare(
      `SELECT r.id AS reviewId, CASE WHEN s.direction = 'pai2en' THEN s.paite_prompt ELSE s.english END AS english, s.direction, a.paite AS yours, r.decision, r.accepted_answer_id AS acc, r.final_paite AS fin, a.id AS aid, a.status, r.note, rv.name AS reviewer
       FROM reviews r
       JOIN sentences s ON s.id = r.sentence_id AND s.status <> 'retired'
       JOIN answers a ON a.sentence_id = r.sentence_id AND a.phone_id = ?1
         AND a.id IN (SELECT value FROM json_each(COALESCE(r.answer_ids, '[]')))
       LEFT JOIN reviewers rv ON lower(rv.email) = lower(r.reviewer_email)
       WHERE r.id > ?2 AND r.undone_at IS NULL AND r.decision <> 'retire'
         AND r.id = (SELECT MAX(id) FROM reviews WHERE sentence_id = r.sentence_id AND undone_at IS NULL)
       ORDER BY r.id DESC, a.id LIMIT 20`,
    )
    .bind(phoneId, after)
    .all<{ reviewId: number; english: string; direction: string; yours: string; decision: string; acc: number | null; fin: string | null; aid: number; status: string; note: string | null; reviewer: string | null }>();
  return rows.results.map((x) => {
    const mine = x.decision === "accept" && x.acc === x.aid;
    const result = x.decision === "reject" ? "retry" : mine ? (x.fin === x.yours ? "correct" : "fixed") : x.status === "also_correct" ? "correct" : "other";
    return { reviewId: x.reviewId, english: x.english, yours: x.yours, result, corrected: result === "fixed" || result === "other" ? x.fin : null, note: x.note, reviewer: x.reviewer, ...(x.direction === "pai2en" && { direction: "pai2en" as const }) };
  });
}

export type MineItem = { id: number; english: string; yours: string; sentAt: string; state: "waiting" | "accepted" | "corrected" | "not_used"; corrected: string | null; note: string | null };

// The phone's own answers with the state feedbackFor would give them: the latest not-undone review of the sentence decides.
const MINE = `WITH m AS (
  SELECT a.id, a.paite, a.status, a.created_at, s.english, s.direction, s.paite_prompt,
    r.decision, r.accepted_answer_id AS acc, r.final_paite AS fin, r.note
  FROM answers a JOIN sentences s ON s.id = a.sentence_id
  LEFT JOIN reviews r ON r.sentence_id = a.sentence_id AND r.undone_at IS NULL
    AND r.id = (SELECT MAX(id) FROM reviews WHERE sentence_id = a.sentence_id AND undone_at IS NULL)
    AND a.id IN (SELECT value FROM json_each(COALESCE(r.answer_ids, '[]')))
  WHERE a.phone_id = ?1),
st AS (
  SELECT m.*, CASE WHEN decision IS NULL THEN 'waiting'
    WHEN decision IN ('reject', 'retire') THEN 'not_used'
    WHEN decision = 'accept' AND acc = id THEN CASE WHEN fin = paite THEN 'accepted' ELSE 'corrected' END
    WHEN status = 'also_correct' THEN 'accepted' ELSE 'corrected' END AS state FROM m)`;

export async function mineFor(db: D1Database, phoneId: string): Promise<{ items: MineItem[]; totals: { sent: number; waiting: number; accepted: number; corrected: number } }> {
  // Every row reads English small, Paite large: in a Paite-to-English task the writer's answer is the
  // English, so the two sides swap.
  const [list, tot] = await db.batch([
    db.prepare(`${MINE} SELECT id, CASE WHEN direction = 'pai2en' THEN paite ELSE english END AS english, CASE WHEN direction = 'pai2en' THEN paite_prompt ELSE paite END AS yours, created_at AS sentAt, state, fin, note FROM st ORDER BY id DESC LIMIT 30`).bind(phoneId),
    db.prepare(`${MINE} SELECT count(*) AS sent, COALESCE(SUM(state = 'waiting'), 0) AS waiting, COALESCE(SUM(state = 'accepted'), 0) AS accepted, COALESCE(SUM(state = 'corrected'), 0) AS corrected FROM st`).bind(phoneId),
  ]);
  const items = (list.results as { id: number; english: string; yours: string; sentAt: string; state: MineItem["state"]; fin: string | null; note: string | null }[]).map((x) => ({
    id: x.id, english: x.english, yours: x.yours, sentAt: x.sentAt, state: x.state, corrected: x.state === "corrected" ? x.fin : null, note: x.note,
  }));
  return { items, totals: tot.results[0] as { sent: number; waiting: number; accepted: number; corrected: number } };
}
