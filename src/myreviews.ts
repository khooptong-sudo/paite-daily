// My reviews (/review/mine): everything a reviewer decided, in every lane, newest first. They keep private
// notes on any of it, correct a sentence review (accepted Paite, register, note) or the note on a review in
// the other lanes, and undo where that lane allows it (the page calls the lane's own undo endpoint).
// Every edit keeps the old values in review_edits. An edit to a sentence line that is already in a
// published export file reopens that file's range, so the nightly export writes it again (export.ts).
import { cleanText, isId } from "./text";
import { json, type Env } from "./types";

const PAGE = 30;
const KINDS = ["sentence", "saying", "word", "link", "recording", "wordrec", "oral", "elderq", "elderans", "attempt", "nwthing", "nwproposal", "wiki", "writing", "song", "dictfix"] as const;
type Kind = (typeof KINDS)[number];

/** One row of the list. `at` is UTC 'YYYY-MM-DD HH:MM:SS'. */
type Item = {
  kind: Kind; id: number; title: string; text: string | null; decision: string; at: string; note: string | null;
  undone?: boolean; open?: string | null; view?: string | null; undo?: { path: string; body: Record<string, unknown> } | null;
  // sentence only
  register?: string | null; answerPaite?: string | null; published?: boolean; edited?: boolean;
  notes?: { id: number; body: string; at: string }[];
};

// SQL for an INTEGER ms column as the same text the TEXT columns hold.
const ms = (c: string) => `datetime(${c} / 1000, 'unixepoch')`;
// Rows decide() writes to keep a contributor's text before a reviewer corrected a variant; not reviews of their own.
const NOT_HISTORY = "NOT (r.decision = 'variant' AND r.accepted_answer_id IS NOT NULL AND r.note = 'edited variant: original text')";

// One query per lane in the main database. ?1 = email, ?2 = cursor (rows at or before it). Columns:
// id, title, text, decision, at, note, extra (lane-specific).
const LANES: { kind: Kind; sql: string }[] = [
  { kind: "sentence", sql: `SELECT r.id, CASE WHEN s.direction = 'pai2en' AND s.paite_prompt IS NOT NULL THEN s.paite_prompt ELSE s.english END AS title,
      r.final_paite AS text, r.decision, r.created_at AS at, r.note, r.undone_at AS extra, r.register, a.paite AS answer_paite, r.sentence_id AS sid,
      (SELECT count(*) FROM review_edits e WHERE e.kind = 'sentence' AND e.ref_id = r.id) AS edits
    FROM reviews r JOIN sentences s ON s.id = r.sentence_id LEFT JOIN answers a ON a.id = r.accepted_answer_id
    WHERE r.reviewer_email = ?1 COLLATE NOCASE AND r.created_at <= ?2 AND ${NOT_HISTORY}` },
  { kind: "saying", sql: `SELECT r.id, COALESCE(p.paite, p.english, '') AS title, COALESCE(r.final_paite, pa.paite) AS text, r.decision, r.created_at AS at, r.note,
      r.undone_at AS extra, r.proverb_id AS sid
    FROM proverb_reviews r JOIN proverbs p ON p.id = r.proverb_id LEFT JOIN proverb_answers pa ON pa.id = r.answer_id
    WHERE lower(r.reviewer_email) = lower(?1) AND r.created_at <= ?2` },
  { kind: "word", sql: `SELECT id, paite AS title, english AS text, status AS decision, decided_at AS at, NULL AS note, NULL AS extra
    FROM word_submissions WHERE decided_by = ?1 COLLATE NOCASE AND decided_at IS NOT NULL AND decided_at <= ?2` },
  { kind: "link", sql: `SELECT id, paite AS title, (CASE kind WHEN 'same' THEN 'Same as: ' ELSE 'Opposite of: ' END) || other AS text, status AS decision,
      decided_at AS at, NULL AS note, NULL AS extra
    FROM word_links WHERE decided_by = ?1 COLLATE NOCASE AND decided_at IS NOT NULL AND decided_at <= ?2` },
  { kind: "recording", sql: `SELECT g.id, s.english AS title, g.paite AS text, g.status AS decision, g.reviewed_at AS at, g.review_note AS note, NULL AS extra
    FROM recordings g JOIN sentences s ON s.id = g.sentence_id
    WHERE g.reviewed_by = ?1 COLLATE NOCASE AND g.status <> 'pending' AND g.reviewed_at IS NOT NULL AND g.reviewed_at <= ?2` },
  { kind: "wordrec", sql: `SELECT id, word AS title, NULL AS text, status AS decision, reviewed_at AS at, review_note AS note, NULL AS extra
    FROM word_recordings WHERE reviewed_by = ?1 COLLATE NOCASE AND status <> 'pending' AND reviewed_at IS NOT NULL AND reviewed_at <= ?2` },
  { kind: "oral", sql: `SELECT id, COALESCE(NULLIF(speaker_name, ''), 'Oral history') AS title, summary AS text, status AS decision, ${ms("reviewed_at")} AS at,
      review_note AS note, NULL AS extra
    FROM oral_recordings WHERE reviewed_by = ?1 COLLATE NOCASE AND status IN ('accepted', 'rejected', 'withdrawn') AND reviewed_at IS NOT NULL AND ${ms("reviewed_at")} <= ?2` },
  { kind: "elderq", sql: `SELECT id, text AS title, NULL AS text, status AS decision, ${ms("reviewed_at")} AS at, review_note AS note, NULL AS extra
    FROM elder_questions WHERE reviewed_by = ?1 COLLATE NOCASE AND status <> 'pending' AND reviewed_at IS NOT NULL AND ${ms("reviewed_at")} <= ?2` },
  { kind: "elderans", sql: `SELECT a.id, q.text AS title, a.transcript AS text, a.status AS decision, ${ms("a.reviewed_at")} AS at, a.review_note AS note, NULL AS extra
    FROM elder_answers a JOIN elder_questions q ON q.id = a.question_id
    WHERE a.reviewed_by = ?1 COLLATE NOCASE AND a.status <> 'pending' AND a.reviewed_at IS NOT NULL AND ${ms("a.reviewed_at")} <= ?2` },
  { kind: "attempt", sql: `SELECT id, english AS title, corrected AS text, status AS decision, ${ms("reviewed_at")} AS at, note, NULL AS extra
    FROM learner_attempts WHERE reviewed_by = ?1 COLLATE NOCASE AND status IN ('corrected', 'correct', 'not_taken') AND reviewed_at IS NOT NULL AND ${ms("reviewed_at")} <= ?2` },
  { kind: "nwthing", sql: `SELECT id, english AS title, note AS text, status AS decision, ${ms("reviewed_at")} AS at, review_note AS note, NULL AS extra
    FROM nw_things WHERE reviewed_by = ?1 COLLATE NOCASE AND status <> 'pending' AND reviewed_at IS NOT NULL AND ${ms("reviewed_at")} <= ?2` },
  { kind: "nwproposal", sql: `SELECT p.id, t.english AS title, p.paite AS text, p.status AS decision, ${ms("p.reviewed_at")} AS at, p.review_note AS note, NULL AS extra
    FROM nw_proposals p JOIN nw_things t ON t.id = p.thing_id
    WHERE p.reviewed_by = ?1 COLLATE NOCASE AND p.status IN ('open', 'rejected', 'recommended') AND p.reviewed_at IS NOT NULL AND ${ms("p.reviewed_at")} <= ?2` },
  { kind: "writing", sql: `SELECT id, title, NULL AS text, status AS decision, ${ms("COALESCE(published_at, updated_at)")} AS at, review_note AS note, slug AS extra
    FROM writings WHERE reviewed_by = ?1 COLLATE NOCASE AND status IN ('published', 'rejected', 'withdrawn') AND ${ms("COALESCE(published_at, updated_at)")} <= ?2` },
  { kind: "song", sql: `SELECT l.id, so.title || ' · line ' || l.n AS title, l.paite || COALESCE(' / ' || l.english, '') AS text, l.status AS decision,
      ${ms("l.reviewed_at")} AS at, l.review_note AS note, so.slug AS extra
    FROM song_lines l JOIN songs so ON so.id = l.song_id
    WHERE l.reviewed_by = ?1 COLLATE NOCASE AND l.reviewed_at IS NOT NULL AND ${ms("l.reviewed_at")} <= ?2` },
  { kind: "dictfix", sql: `SELECT id, head AS title, suggestion AS text, status AS decision, ${ms("decided_at")} AS at, note, NULL AS extra
    FROM dictionary_fixes WHERE decided_by = ?1 COLLATE NOCASE AND status <> 'pending' AND decided_at IS NOT NULL AND ${ms("decided_at")} <= ?2` },
];
const WIKI_SQL = `SELECT id, title, url AS text, status AS decision, ${ms("decided_at")} AS at, NULL AS note, NULL AS extra
  FROM kb_sources WHERE decided_by = ?1 COLLATE NOCASE AND status <> 'pending' AND decided_at IS NOT NULL AND ${ms("decided_at")} <= ?2`;

// Where each lane's own review page is, for the fuller edits that page offers.
const OPEN: Partial<Record<Kind, string>> = {
  saying: "/review/proverbs", word: "/review", link: "/review", recording: "/review/audio", wordrec: "/review/audio",
  oral: "/review/oral", elderq: "/review/elder", elderans: "/review/elder", attempt: "/review/attempts", nwthing: "/review/new-words", nwproposal: "/review/new-words", wiki: "/review/wiki", writing: "/review/writings", song: "/review/songs", dictfix: "/review",
};
// Lanes whose review note can be changed here, by table and reviewer column.
const NOTE_EDIT: Partial<Record<Kind, { table: string; by: string; col: string }>> = {
  saying: { table: "proverb_reviews", by: "reviewer_email", col: "note" },
  recording: { table: "recordings", by: "reviewed_by", col: "review_note" },
  wordrec: { table: "word_recordings", by: "reviewed_by", col: "review_note" },
  oral: { table: "oral_recordings", by: "reviewed_by", col: "review_note" },
  elderq: { table: "elder_questions", by: "reviewed_by", col: "review_note" },
  elderans: { table: "elder_answers", by: "reviewed_by", col: "review_note" },
  attempt: { table: "learner_attempts", by: "reviewed_by", col: "note" },
  nwthing: { table: "nw_things", by: "reviewed_by", col: "review_note" },
  nwproposal: { table: "nw_proposals", by: "reviewed_by", col: "review_note" },
  writing: { table: "writings", by: "reviewed_by", col: "review_note" },
  song: { table: "song_lines", by: "reviewed_by", col: "review_note" },
};

type Raw = { id: number; title: string; text: string | null; decision: string; at: string; note: string | null; extra: string | null;
  register?: string | null; answer_paite?: string | null; sid?: number; edits?: number };

async function exportedUpTo(db: D1Database): Promise<number> {
  return (await db.prepare("SELECT COALESCE(MAX(last_review_id), 0) AS n FROM exports").first<{ n: number }>())?.n ?? 0;
}

async function list(env: Env, email: string, cursor: string): Promise<{ items: Item[]; more: string | null }> {
  const db = env.DB;
  const runs = LANES.map((l) => db.prepare(`${l.sql} ORDER BY at DESC LIMIT ${PAGE + 1}`).bind(email, cursor).all<Raw>().then((r) => r.results.map((x) => ({ kind: l.kind, x }))));
  if (env.WIKI) runs.push(env.WIKI.prepare(`${WIKI_SQL} ORDER BY at DESC LIMIT ${PAGE + 1}`).bind(email, cursor).all<Raw>().then((r) => r.results.map((x) => ({ kind: "wiki" as Kind, x }))));
  const all = (await Promise.all(runs)).flat().sort((a, b) => (a.x.at < b.x.at ? 1 : a.x.at > b.x.at ? -1 : b.x.id - a.x.id));
  const page = all.slice(0, PAGE);
  const more = all.length > PAGE ? page[page.length - 1].x.at : null;

  // Undo for a sentence works only on its newest review that is not yet published (reviewdb.undo);
  // for a saying it undoes the reviewer's newest decision on it (proverbreview.undoProverbReview).
  const pub = await exportedUpTo(db);
  const sents = page.filter((p) => p.kind === "sentence").map((p) => p.x.sid);
  const latest = new Map<number, number>();
  if (sents.length) for (const r of (await db.prepare(`SELECT sentence_id, MAX(id) AS n FROM reviews WHERE undone_at IS NULL
      AND sentence_id IN (SELECT value FROM json_each(?1)) GROUP BY sentence_id`).bind(JSON.stringify(sents)).all<{ sentence_id: number; n: number }>()).results) latest.set(r.sentence_id, r.n);
  const says = page.filter((p) => p.kind === "saying").map((p) => p.x.sid);
  const sayLatest = new Map<number, number>();
  if (says.length) for (const r of (await db.prepare(`SELECT proverb_id, MAX(id) AS n FROM proverb_reviews WHERE undone_at IS NULL AND lower(reviewer_email) = lower(?2)
      AND proverb_id IN (SELECT value FROM json_each(?1)) GROUP BY proverb_id`).bind(JSON.stringify(says), email).all<{ proverb_id: number; n: number }>()).results) sayLatest.set(r.proverb_id, r.n);

  const keys = page.map((p) => ({ k: p.kind, i: p.x.id }));
  const notes = keys.length
    ? (await db.prepare(`SELECT n.id, n.kind, n.ref_id, n.body, n.created_at FROM review_notes n
         JOIN json_each(?2) j ON json_extract(j.value, '$.k') = n.kind AND json_extract(j.value, '$.i') = n.ref_id
         WHERE n.reviewer_email = ?1 COLLATE NOCASE ORDER BY n.id`).bind(email, JSON.stringify(keys))
        .all<{ id: number; kind: string; ref_id: number; body: string; created_at: string }>()).results
    : [];

  const items = page.map(({ kind, x }): Item => {
    const it: Item = { kind, id: x.id, title: x.title, text: x.text, decision: x.decision, at: x.at, note: x.note, open: OPEN[kind] ?? null, view: null, undo: null,
      notes: notes.filter((n) => n.kind === kind && n.ref_id === x.id).map((n) => ({ id: n.id, body: n.body, at: n.created_at })) };
    if (kind === "sentence") {
      const undone = !!x.extra;
      Object.assign(it, { undone, register: x.register ?? null, answerPaite: x.answer_paite ?? null, edited: (x.edits ?? 0) > 0,
        published: x.decision === "accept" && x.id <= pub,
        undo: !undone && x.id > pub && latest.get(x.sid!) === x.id ? { path: "/review/api/undo", body: { reviewId: x.id } } : null });
    } else if (kind === "saying") {
      it.undone = !!x.extra;
      it.view = `/proverbs?s=${x.sid}#p-${x.sid}`;
      if (!it.undone && sayLatest.get(x.sid!) === x.id) it.undo = { path: "/review/api/proverbs/undo", body: { proverbId: x.sid } };
    } else if (kind === "recording") {
      it.view = x.decision === "accepted" ? `/audio/${x.id}` : null;
      it.undo = { path: "/review/api/recordings/undo", body: { id: x.id } };
    } else if (kind === "wordrec") {
      it.view = x.decision === "accepted" ? `/audio/w/${x.id}` : null;
      it.undo = { path: "/review/api/recordings/words/undo", body: { id: x.id } };
    } else if (kind === "oral") {
      it.view = x.decision === "accepted" ? `/oral/${x.id}` : null;
      if (x.decision !== "withdrawn") it.undo = { path: "/review/api/oral/undo", body: { id: x.id } };
    } else if (kind === "elderq") {
      it.view = x.decision === "open" || x.decision === "closed" ? "/elder/answer" : null;
      it.undo = { path: "/review/api/elder/questions/undo", body: { id: x.id } };
    } else if (kind === "elderans") {
      it.view = x.decision === "accepted" ? `/audio/elder/${x.id}` : null;
      if (x.decision !== "withdrawn") it.undo = { path: "/review/api/elder/answers/undo", body: { id: x.id } };
    } else if (kind === "attempt") {
      it.undo = { path: "/review/api/attempts/undo", body: { id: x.id } };
    } else if (kind === "nwthing") {
      it.undo = { path: "/review/api/new-words/thing/undo", body: { id: x.id } };
    } else if (kind === "nwproposal") {
      it.undo = { path: "/review/api/new-words/proposal/undo", body: { id: x.id } };
    } else if (kind === "writing") {
      it.view = x.decision === "published" && x.extra ? `/writings/${x.extra}` : null;
    } else if (kind === "song") {
      it.view = x.extra ? `/la/${x.extra}` : null;
    }
    return it;
  });
  return { items, more };
}

/** The row a reviewer may change: their own (or any, for an owner). Null when missing; "not_yours" when someone else's. */
async function ownSentenceReview(db: D1Database, id: number, email: string, owner: boolean) {
  const r = await db.prepare("SELECT id, reviewer_email, decision, final_paite, register, note, undone_at FROM reviews WHERE id = ?1")
    .bind(id).first<{ id: number; reviewer_email: string; decision: string; final_paite: string | null; register: string | null; note: string | null; undone_at: string | null }>();
  if (!r) return null;
  if (!owner && r.reviewer_email.toLowerCase() !== email.toLowerCase()) return "not_yours" as const;
  return r;
}

async function reviewedBy(env: Env, kind: Kind, id: number): Promise<string | null | undefined> {
  const q: Record<Kind, [D1Database | undefined, string]> = {
    sentence: [env.DB, "SELECT reviewer_email AS e FROM reviews WHERE id = ?1"],
    saying: [env.DB, "SELECT reviewer_email AS e FROM proverb_reviews WHERE id = ?1"],
    word: [env.DB, "SELECT decided_by AS e FROM word_submissions WHERE id = ?1"],
    link: [env.DB, "SELECT decided_by AS e FROM word_links WHERE id = ?1"],
    recording: [env.DB, "SELECT reviewed_by AS e FROM recordings WHERE id = ?1"],
    wordrec: [env.DB, "SELECT reviewed_by AS e FROM word_recordings WHERE id = ?1"],
    oral: [env.DB, "SELECT reviewed_by AS e FROM oral_recordings WHERE id = ?1"],
    elderq: [env.DB, "SELECT reviewed_by AS e FROM elder_questions WHERE id = ?1"],
    elderans: [env.DB, "SELECT reviewed_by AS e FROM elder_answers WHERE id = ?1"],
    attempt: [env.DB, "SELECT reviewed_by AS e FROM learner_attempts WHERE id = ?1"],
    nwthing: [env.DB, "SELECT reviewed_by AS e FROM nw_things WHERE id = ?1"],
    nwproposal: [env.DB, "SELECT reviewed_by AS e FROM nw_proposals WHERE id = ?1"],
    wiki: [env.WIKI, "SELECT decided_by AS e FROM kb_sources WHERE id = ?1"],
    writing: [env.DB, "SELECT reviewed_by AS e FROM writings WHERE id = ?1"],
    song: [env.DB, "SELECT reviewed_by AS e FROM song_lines WHERE id = ?1"],
    dictfix: [env.DB, "SELECT decided_by AS e FROM dictionary_fixes WHERE id = ?1"],
  };
  const [db, sql] = q[kind];
  if (!db) return undefined;
  const r = await db.prepare(sql).bind(id).first<{ e: string | null }>();
  return r ? r.e : undefined;
}

const isKind = (k: unknown): k is Kind => typeof k === "string" && (KINDS as readonly string[]).includes(k);

export async function handleMyReviews(env: Env, email: string, owner: boolean, method: string, path: string, q: URLSearchParams, b: Record<string, unknown>): Promise<Response | null> {
  const db = env.DB;
  if (path === "" && method === "GET") {
    const before = q.get("before");
    const cursor = before && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(before) ? before : "9999-12-31 23:59:59";
    return json(await list(env, email, cursor));
  }

  // A sentence review: accepted Paite, register and note.
  if (path === "/edit" && method === "POST") {
    if (!isId(b.reviewId)) return json({ error: "bad_request" }, 400);
    for (const k of ["finalPaite", "note"]) if (b[k] !== undefined && b[k] !== null && typeof b[k] !== "string") return json({ error: "bad_request" }, 400);
    if (b.register !== undefined && !["spoken", "written", "both"].includes(b.register as string)) return json({ error: "bad_request" }, 400);
    const r = await ownSentenceReview(db, b.reviewId as number, email, owner);
    if (!r) return json({ error: "not_found" }, 404);
    if (r === "not_yours") return json({ error: "not_yours" }, 403);
    if (r.undone_at) return json({ error: "undone", message: "This review was undone." }, 409);
    let finalPaite = r.final_paite, register = r.register;
    if (b.finalPaite !== undefined) {
      if (r.decision !== "accept") return json({ error: "bad_request", message: "Only an accepted line has Paite to correct." }, 400);
      const t = cleanText(b.finalPaite, 300);
      if (!t) return json({ error: "bad_request", message: "The Paite line cannot be empty." }, 400);
      finalPaite = t;
    }
    if (b.register !== undefined) {
      if (r.decision !== "accept") return json({ error: "bad_request" }, 400);
      register = b.register as string;
    }
    const note = b.note === undefined ? r.note : typeof b.note === "string" && b.note.trim() ? cleanText(b.note, 300) || null : null;
    if (finalPaite === r.final_paite && register === r.register && note === r.note) return json({ ok: true, changed: false });
    const stmts = [
      db.prepare("INSERT INTO review_edits (kind, ref_id, editor_email, old_final_paite, old_register, old_note) VALUES ('sentence', ?1, ?2, ?3, ?4, ?5)")
        .bind(r.id, email, r.final_paite, r.register, r.note),
      db.prepare("UPDATE reviews SET final_paite = ?2, register = ?3, note = ?4 WHERE id = ?1 AND undone_at IS NULL").bind(r.id, finalPaite, register, note),
    ];
    // A published accepted line: write its export file again tonight with the correction.
    if (r.decision === "accept" && (finalPaite !== r.final_paite || register !== r.register)) {
      stmts.push(db.prepare("UPDATE exports SET done = 0 WHERE ?1 BETWEEN first_review_id AND last_review_id").bind(r.id));
    }
    await db.batch(stmts);
    return json({ ok: true, changed: true });
  }

  // The review note in the other lanes that keep one.
  if (path === "/review-note" && method === "POST") {
    if (!isKind(b.kind) || !isId(b.id) || (b.note !== null && typeof b.note !== "string")) return json({ error: "bad_request" }, 400);
    const t = NOTE_EDIT[b.kind];
    if (!t) return json({ error: "bad_request" }, 400);
    const row = await db.prepare(`SELECT ${t.by} AS e, ${t.col} AS note FROM ${t.table} WHERE id = ?1`).bind(b.id).first<{ e: string | null; note: string | null }>();
    if (!row) return json({ error: "not_found" }, 404);
    if (!owner && (row.e ?? "").toLowerCase() !== email.toLowerCase()) return json({ error: "not_yours" }, 403);
    const note = typeof b.note === "string" && b.note.trim() ? cleanText(b.note, 500) || null : null;
    if (note === row.note) return json({ ok: true, changed: false });
    await db.batch([
      db.prepare("INSERT INTO review_edits (kind, ref_id, editor_email, old_note) VALUES (?1, ?2, ?3, ?4)").bind(b.kind, b.id, email, row.note),
      db.prepare(`UPDATE ${t.table} SET ${t.col} = ?2 WHERE id = ?1`).bind(b.id, note),
    ]);
    return json({ ok: true, changed: true });
  }

  // Private notes, on anything the reviewer reviewed.
  if (path === "/note" && method === "POST") {
    const kind = b.kind === undefined ? "sentence" : b.kind;
    const id = b.id ?? b.reviewId;
    if (!isKind(kind) || !isId(id)) return json({ error: "bad_request" }, 400);
    const body = cleanText(b.body, 1000);
    if (!body) return json({ error: "bad_request", message: "Write something first." }, 400);
    const by = await reviewedBy(env, kind, id as number);
    if (by === undefined) return json({ error: "not_found" }, 404);
    if (!owner && (by ?? "").toLowerCase() !== email.toLowerCase()) return json({ error: "not_yours" }, 403);
    const row = await db.prepare("INSERT INTO review_notes (kind, ref_id, reviewer_email, body) VALUES (?1, ?2, ?3, ?4) RETURNING id, created_at")
      .bind(kind, id, email, body).first<{ id: number; created_at: string }>();
    return json({ ok: true, note: { id: row!.id, body, at: row!.created_at } });
  }

  if (path === "/note/delete" && method === "POST") {
    if (!isId(b.id)) return json({ error: "bad_request" }, 400);
    const res = await db.prepare("DELETE FROM review_notes WHERE id = ?1 AND reviewer_email = ?2 COLLATE NOCASE").bind(b.id, email).run();
    return res.meta.changes ? json({ ok: true }) : json({ error: "not_found" }, 404);
  }
  return null;
}
