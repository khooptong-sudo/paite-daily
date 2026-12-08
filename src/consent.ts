import type { Env } from "./types";

type Db = Pick<Env, "DB">;

// Consent records (plans/031-consent-records.md): one row in `consents` per item people send, saying who agreed,
// to what words, how and when. Append-only: a row is only ever updated to set withdrawn_at, never deleted.
// `who` is internal (phone, writer or reviewer email): shown only on the owner's /admin list.

/** The words each form shows. Pages render these, or a test checks the static page says the same. */
export const TERMS = {
  answer: "Your translations are free for everyone to use, with credit (CC BY 4.0)",
  recording: "I agree my voice reading this line is published under CC BY 4.0, with my name if I gave one.",
  wordRecording: "I agree my voice is published under CC BY 4.0.",
  writing: "I wrote this, and I agree to share it under CC BY 4.0.",
  notice: "Shared under CC BY 4.0, with your name if you gave one.",
  comment: "Your comment is public.",
  avatar: "This photo is of me, or I may share it, and it can be shown on my writer page.",
  songTranslation: "I agree my English translations of song lines may be shown on Paite Daily with my name and shared in the open dataset under CC BY 4.0 when the song itself is open.",
  pieceImage: "Only add pictures you took, or may share with this piece.",
  // The elder's three choices on the recording page (public/record/prompts.js carries the same English).
  oralOpen: "I agree this recording may be heard by anyone on Paite Daily and the Paite Wiki, and its details, time marks and transcript shared in the open dataset under CC BY 4.0. A copy is also kept at PARADISEC, a language archive, where anyone may listen.",
  oralWiki: "I agree this recording may be heard on the Paite Wiki only. It is not put in any dataset.",
  elderOpen: "I agree my voice answer and its written Paite may be heard and read by anyone on Paite Daily, and shared in the open dataset under CC BY 4.0, with my name if I chose to show it.",
  elderWiki: "I agree my voice answer and its written Paite may be heard and read on Paite Daily only. It is not put in any dataset.",
  learnerAttempt: "Your attempt and its correction may be shared in the open dataset under CC BY 4.0, without your name, to help people learn Paite. The corrected sentence joins the verified sentences.",
  oralArchive: "I agree this recording is kept in the Paite Daily archive and at PARADISEC, a language archive, closed to the public.",
} as const;
export const CC_BY = "CC-BY-4.0";
export const EVIDENCE_LABEL = "How did the author agree?";
export const EVIDENCE_HINT = "For example: WhatsApp from the author, 3 Dec 2026";

export type Consent = {
  kind: string; itemId?: string | number | null; // omitted: the row the previous statement of the batch inserted
  who?: string | null; whoName?: string | null; licence: string; terms: string;
  method: "checkbox" | "notice" | "reviewer"; evidence?: string | null; recordedBy?: string | null; at: number;
};

/** The statement that writes a consent row; add it to the same batch as the item insert, or run it right after. */
export function recordConsent(env: Db, c: Consent): D1PreparedStatement {
  const last = c.itemId === undefined || c.itemId === null;
  return env.DB.prepare(
    `INSERT INTO consents (kind, item_id, who, who_name, licence, terms, method, evidence, recorded_by, at)
     SELECT ?1, ${last ? "CAST(last_insert_rowid() AS TEXT)" : "?2"}, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10${last ? " WHERE changes() > 0" : ""}`,
  ).bind(c.kind, last ? null : String(c.itemId), c.who ?? null, c.whoName ?? null, c.licence, c.terms, c.method, c.evidence ?? null, c.recordedBy ?? null, c.at);
}

/** The statement that marks an item's agreement withdrawn (the owner of the item asked for it to come down). */
export function withdrawConsent(env: Db, kind: string, itemId: string | number, reason: string, now: number): D1PreparedStatement {
  return env.DB.prepare("UPDATE consents SET withdrawn_at = ?4, withdrawn_reason = ?3 WHERE kind = ?1 AND item_id = ?2 AND withdrawn_at IS NULL").bind(kind, String(itemId), reason, now);
}

type Row = Record<string, string | number | null>;
const COLS = ["id", "kind", "item_id", "who", "who_name", "licence", "terms", "method", "evidence", "recorded_by", "at", "withdrawn_at", "withdrawn_reason"];

/** The owner's list: newest 100, or the rows matching a kind, an item id, "kind item" or part of a name. */
export async function listConsents(env: Db, q: string): Promise<Row[]> {
  const like = "%" + q.replace(/[!%_]/g, "!$&") + "%";
  const { results } = await env.DB.prepare(
    `SELECT ${COLS.join(", ")} FROM consents WHERE ?1 = '' OR kind = ?1 OR item_id = ?1 OR kind || ' ' || item_id = ?1 OR who_name LIKE ?2 ESCAPE '!' ORDER BY id DESC LIMIT 100`,
  ).bind(q, like).all<Row>();
  return results;
}

/** Every row as CSV (owner only: it carries `who`). */
export async function consentsCsv(env: Db): Promise<string> {
  const { results } = await env.DB.prepare(`SELECT ${COLS.join(", ")} FROM consents ORDER BY id`).all<Row>();
  const cell = (v: string | number | null) => {
    let t = v === null ? "" : String(v);
    if (typeof v === "string" && /^[=+\-@]/.test(t)) t = "'" + t; // a spreadsheet must not run a typed name as a formula
    return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  return [COLS.join(","), ...results.map((r) => COLS.map((c) => cell(r[c])).join(","))].join("\r\n") + "\r\n";
}
