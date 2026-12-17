import { cleanText } from "./text";
import { ownSql, type Me } from "./own";

const LOCK_MS = 10 * 60_000;
// Long enough that a skipped sentence does not come back in the same sitting,
// short enough that a lone reviewer sees it again on the next visit.
const SKIP_MS = 2 * 60 * 60_000;

export type ReviewCard = {
  sentence: { id: number; english: string; direction: string; paite_prompt: string | null };
  answers: { id: number; paite: string; register: string; contributor_name: string | null; explanation: string | null; ai_note: string | null; ai_flag: string | null }[];
};

export type Decision = {
  sentenceId: number;
  decision: "accept" | "reject" | "retire" | "variant";
  answerIds: number[];
  answerId?: number;
  finalPaite?: string;
  /** An approved Laigelhdan rule the correction follows (checked by the caller). */
  style_rule_id?: number;
  register?: string;
  note?: string;
  alsoCorrect?: number[];
  /** Corrected text for answers ticked also-correct, by answer id. */
  variantEdits?: Record<string, string>;
};

/** A sentence holding one of this reviewer's own fresh answers goes to the other reviewers (own.ts). Slots ?1 now, ?3-?5. */
export const NOT_OWN_SENTENCE = ` AND NOT EXISTS (SELECT 1 FROM answers o WHERE o.sentence_id = s.id AND o.status = 'new'
  AND ${ownSql("o.phone_id", "o.contributor_name", "o.created_at", { e: 3, n: 4, o: 5, t: 1 })})`;

export async function claimNext(db: D1Database, email: string, now: number, me?: Me): Promise<ReviewCard | null> {
  const candidates = await db
    .prepare(
      `SELECT s.id, s.english, s.direction, s.paite_prompt FROM sentences s
       WHERE s.status IN ('open', 'full')
         AND EXISTS (SELECT 1 FROM answers a WHERE a.sentence_id = s.id AND a.status = 'new')
         AND NOT EXISTS (SELECT 1 FROM locks l WHERE l.sentence_id = s.id AND l.expires_at > ?1 AND l.reviewer_email <> ?2)
         AND NOT EXISTS (SELECT 1 FROM skips k WHERE k.sentence_id = s.id AND k.reviewer_email = ?2 AND k.until > ?1)${me ? NOT_OWN_SENTENCE : ""}
       ORDER BY CASE
           WHEN EXISTS (SELECT 1 FROM answers a WHERE a.sentence_id = s.id AND a.status = 'new' AND a.ai_flag IN ('junk', 'english')) THEN 2
           WHEN s.ai_agree = 1 THEN 0 ELSE 1 END,
         (s.status = 'full') DESC, s.id
       LIMIT 5`,
    )
    .bind(now, email, ...(me ? [me.email, me.name, me.owner] : []))
    .all<ReviewCard["sentence"]>();
  for (const s of candidates.results) {
    const lock = await db
      .prepare(
        `INSERT INTO locks (sentence_id, reviewer_email, expires_at) VALUES (?1, ?2, ?3)
         ON CONFLICT (sentence_id) DO UPDATE SET reviewer_email = excluded.reviewer_email, expires_at = excluded.expires_at
         WHERE locks.expires_at <= ?4 OR locks.reviewer_email = excluded.reviewer_email`,
      )
      .bind(s.id, email, now + LOCK_MS, now)
      .run();
    if (lock.meta.changes !== 1) continue;
    const answers = await db
      .prepare("SELECT id, paite, register, contributor_name, explanation, ai_note, ai_flag FROM answers WHERE sentence_id = ?1 AND status = 'new' ORDER BY id")
      .bind(s.id)
      .all<ReviewCard["answers"][number]>();
    return { sentence: s, answers: answers.results };
  }
  return null;
}

// Pass on a sentence: it stays pending, the lock is handed back at once so
// another reviewer can take it, and this reviewer is not offered it again
// until the skip runs out.
export async function skipCard(db: D1Database, email: string, sentenceId: number, now: number): Promise<boolean> {
  const s = await db.prepare("SELECT 1 AS ok FROM sentences WHERE id = ?1 AND status IN ('open', 'full')").bind(sentenceId).first();
  if (!s) return false;
  await db.prepare(
    `INSERT INTO skips (sentence_id, reviewer_email, until) VALUES (?1, ?2, ?3)
     ON CONFLICT (sentence_id, reviewer_email) DO UPDATE SET until = excluded.until`,
  )
    .bind(sentenceId, email, now + SKIP_MS).run();
  await db.prepare("DELETE FROM locks WHERE sentence_id = ?1 AND reviewer_email = ?2").bind(sentenceId, email).run();
  return true;
}

async function holdsLock(db: D1Database, sentenceId: number, email: string, now: number): Promise<boolean> {
  const l = await db.prepare("SELECT 1 AS ok FROM locks WHERE sentence_id = ?1 AND reviewer_email = ?2 AND expires_at > ?3")
    .bind(sentenceId, email, now).first();
  return !!l;
}

export async function decide(db: D1Database, email: string, now: number, d: Decision): Promise<number | "no_lock" | "bad_answer"> {
  if (!(await holdsLock(db, d.sentenceId, email, now))) return "no_lock";
  const note = d.note ? cleanText(d.note, 300) : null;
  const register = ["spoken", "written", "both"].includes(d.register ?? "") ? d.register! : null;
  const ids = JSON.stringify(d.answerIds);
  // every id served by the card must still be a new answer of this sentence
  const ok = await db.prepare("SELECT count(*) AS n FROM answers WHERE sentence_id = ?1 AND status = 'new' AND id IN (SELECT value FROM json_each(?2))")
    .bind(d.sentenceId, ids).first<{ n: number }>();
  if (!d.answerIds.length || ok?.n !== new Set(d.answerIds).size) return "bad_answer";
  // Every write is guarded by the caller's live lock; the lock is deleted last, so a second submit writes nothing.
  const G = "EXISTS (SELECT 1 FROM locks WHERE sentence_id = ?1 AND reviewer_email = ?2 AND expires_at > ?3)";
  const stmts: D1PreparedStatement[] = [];
  let lead = 0;

  if (d.decision === "accept") {
    if (!d.answerIds.includes(d.answerId as number)) return "bad_answer";
    const chosen = await db.prepare("SELECT paite, register FROM answers WHERE id = ?1").bind(d.answerId).first<{ paite: string; register: string }>();
    if (!chosen) return "bad_answer";
    const finalPaite = d.finalPaite !== undefined ? cleanText(d.finalPaite, 300) : chosen.paite;
    if (!finalPaite) return "bad_answer";
    const also = (d.alsoCorrect ?? []).filter((x) => x !== d.answerId && d.answerIds.includes(x));
    // A corrected variant is saved with the reviewer's text; the original goes into a history row written before the
    // accept row (so the accept stays the newest review of the sentence, which undo needs).
    const edits = d.variantEdits && typeof d.variantEdits === "object" ? d.variantEdits : {};
    for (const id of also) {
      const text = typeof edits[id] === "string" ? cleanText(edits[id], 300) : "";
      const was = text ? await db.prepare("SELECT paite FROM answers WHERE id = ?1").bind(id).first<{ paite: string }>() : null;
      if (!text || !was || was.paite === text) continue;
      stmts.push(
        db.prepare(`INSERT INTO reviews (sentence_id, reviewer_email, decision, accepted_answer_id, final_paite, note, answer_ids)
          SELECT ?1, ?2, 'variant', ?4, ?5, 'edited variant: original text', ?6 WHERE ${G}`).bind(d.sentenceId, email, now, id, was.paite, ids),
        db.prepare(`UPDATE answers SET paite = ?5 WHERE id = ?4 AND status = 'new' AND ${G}`).bind(d.sentenceId, email, now, id, text),
      );
    }
    lead = stmts.length;
    stmts.push(
      db.prepare(`INSERT INTO reviews (sentence_id, reviewer_email, decision, accepted_answer_id, final_paite, register, note, answer_ids, style_rule_id)
        SELECT ?1, ?2, 'accept', ?4, ?5, ?6, ?7, ?8, ?9 WHERE ${G}`).bind(d.sentenceId, email, now, d.answerId, finalPaite, register ?? chosen.register, note, ids, d.style_rule_id ?? null),
      db.prepare(`UPDATE answers SET status = 'also_correct' WHERE sentence_id = ?1 AND status = 'new' AND id IN (SELECT value FROM json_each(?4)) AND ${G}`)
        .bind(d.sentenceId, email, now, JSON.stringify(also)),
      db.prepare(`UPDATE answers SET status = 'accepted' WHERE id = ?4 AND status = 'new' AND ${G}`).bind(d.sentenceId, email, now, d.answerId),
      db.prepare(`UPDATE answers SET status = 'rejected' WHERE sentence_id = ?1 AND status = 'new' AND id IN (SELECT value FROM json_each(?4)) AND ${G}`)
        .bind(d.sentenceId, email, now, ids),
      db.prepare(`UPDATE sentences SET status = 'verified' WHERE id = ?1 AND ${G}`).bind(d.sentenceId, email, now),
    );
  } else {
    // reject and variant both leave the sentence open; variant keeps the answers as variants instead
    // of throwing them away. retire closes the sentence.
    stmts.push(
      db.prepare(`INSERT INTO reviews (sentence_id, reviewer_email, decision, note, answer_ids) SELECT ?1, ?2, ?4, ?5, ?6 WHERE ${G}`)
        .bind(d.sentenceId, email, now, d.decision, note, ids),
      d.decision === "variant"
        ? db.prepare(`UPDATE answers SET status = 'also_correct' WHERE sentence_id = ?1 AND status = 'new' AND id IN (SELECT value FROM json_each(?4)) AND ${G}`)
            .bind(d.sentenceId, email, now, ids)
        : db.prepare(`UPDATE answers SET status = 'rejected' WHERE sentence_id = ?1 AND status = 'new' AND id IN (SELECT value FROM json_each(?4)) AND ${G}`)
            .bind(d.sentenceId, email, now, ids),
      d.decision === "retire"
        ? db.prepare(`UPDATE sentences SET status = 'retired' WHERE id = ?1 AND ${G}`).bind(d.sentenceId, email, now)
        : db.prepare(`UPDATE sentences SET answer_count = (SELECT min(count(*), 2) FROM answers WHERE sentence_id = ?1 AND status = 'new'),
            status = CASE WHEN (SELECT count(*) FROM answers WHERE sentence_id = ?1 AND status = 'new') >= 2 THEN 'full' ELSE 'open' END WHERE id = ?1 AND ${G}`).bind(d.sentenceId, email, now),
    );
  }
  stmts.push(db.prepare("DELETE FROM locks WHERE sentence_id = ?1 AND reviewer_email = ?2").bind(d.sentenceId, email));
  const res = await db.batch(stmts);
  return res[lead].meta.changes === 1 ? res[lead].meta.last_row_id : "no_lock";
}

export async function undo(db: D1Database, reviewId: number, email: string, owner: boolean): Promise<"ok" | "exported" | "missing" | "not_latest" | "not_yours"> {
  const r = await db.prepare("SELECT sentence_id, reviewer_email FROM reviews WHERE id = ?1 AND undone_at IS NULL").bind(reviewId).first<{ sentence_id: number; reviewer_email: string }>();
  if (!r) return "missing";
  if (!owner && r.reviewer_email.toLowerCase() !== email.toLowerCase()) return "not_yours";
  const last = await db.prepare("SELECT COALESCE(MAX(last_review_id), 0) AS n FROM exports").first<{ n: number }>();
  if (reviewId <= (last?.n ?? 0)) return "exported";
  const latest = await db.prepare("SELECT MAX(id) AS n FROM reviews WHERE sentence_id = ?1 AND undone_at IS NULL").bind(r.sentence_id).first<{ n: number }>();
  if (latest?.n !== reviewId) return "not_latest";
  // A corrected variant goes back to the text the contributor wrote (history rows were written just before this review).
  const mine = `v.decision = 'variant' AND v.accepted_answer_id IS NOT NULL AND v.undone_at IS NULL AND v.sentence_id = ?2 AND v.id < ?1
    AND v.answer_ids = (SELECT answer_ids FROM reviews WHERE id = ?1)`;
  await db.batch([
    db.prepare(`UPDATE answers SET paite = (SELECT v.final_paite FROM reviews v WHERE ${mine} AND v.accepted_answer_id = answers.id ORDER BY v.id DESC LIMIT 1)
      WHERE sentence_id = ?2 AND EXISTS (SELECT 1 FROM reviews v WHERE ${mine} AND v.accepted_answer_id = answers.id)`).bind(reviewId, r.sentence_id),
    db.prepare(`UPDATE reviews SET undone_at = datetime('now') WHERE id IN (SELECT v.id FROM reviews v WHERE ${mine})`).bind(reviewId, r.sentence_id),
    db.prepare("UPDATE reviews SET undone_at = datetime('now') WHERE id = ?1").bind(reviewId),
    db.prepare("UPDATE answers SET status = 'new' WHERE sentence_id = ?2 AND id IN (SELECT value FROM json_each((SELECT COALESCE(answer_ids, '[]') FROM reviews WHERE id = ?1)))").bind(reviewId, r.sentence_id),
    db.prepare(`UPDATE sentences SET answer_count = (SELECT min(count(*), 2) FROM answers WHERE sentence_id = ?1 AND status = 'new'),
        status = CASE WHEN (SELECT count(*) FROM answers WHERE sentence_id = ?1 AND status = 'new') >= 2 THEN 'full' ELSE 'open' END WHERE id = ?1`).bind(r.sentence_id),
  ]);
  return "ok";
}
