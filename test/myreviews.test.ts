import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addSentences, call, fakeDeps, NOW, PHONE_A, PHONE_B, session } from "./helpers";

const as = (email: string | null, now = NOW) => fakeDeps({ verifyReviewer: async () => email, now: () => now });
const rev = (path: string, body?: unknown, email: string | null = "rev@example.org") =>
  call(path, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }, as(email));

type Item = { kind: string; id: number; decision: string; text: string | null; note: string | null; published?: boolean; edited?: boolean; undo: { path: string } | null; notes: { id: number; body: string }[] };
type Mine = { items: Item[]; more: string | null };
const find = (m: Mine, kind: string, id: number) => m.items.find((x) => x.kind === kind && x.id === id);

async function accepted(english: string) {
  const [id] = await addSentences(english);
  const ids: number[] = [];
  for (const [i, p] of [PHONE_A, PHONE_B].entries()) {
    const r = await call("/api/answer", { method: "POST", session: await session(p), body: JSON.stringify({ sentenceId: id, paite: `Paite ${english} ${i}`, register: "both" }) });
    expect(r.status).toBeLessThan(300);
  }
  const card = await (await rev("/review/api/next")).json<{ sentence: { id: number }; answers: { id: number }[] }>();
  const answerIds = card.answers.map((a) => a.id); ids.push(...answerIds);
  const d = await (await rev("/review/api/decide", { sentenceId: card.sentence.id, decision: "accept", answerIds, answerId: answerIds[0] })).json<{ reviewId: number }>();
  return d.reviewId;
}

describe("my reviews", () => {
  const saved = env.REVIEWERS;
  beforeEach(() => { env.REVIEWERS = JSON.stringify({ ...JSON.parse(saved), "other@example.org": "Other" }); });
  afterEach(() => { env.REVIEWERS = saved; });
  it("lists own reviews, edits with history, notes are private, published edits reopen the export", async () => {
    const reviewId = await accepted("Where are you going?");
    let mine = await (await rev("/review/api/mine")).json<Mine>();
    const r = find(mine, "sentence", reviewId)!;
    expect(r.decision).toBe("accept");
    expect(r.undo?.path).toBe("/review/api/undo");
    expect(r.published).toBe(false);

    // another reviewer sees none of it and cannot edit it
    const other = await (await rev("/review/api/mine", undefined, "other@example.org")).json<Mine>();
    expect(find(other, "sentence", reviewId)).toBeUndefined();
    expect((await rev("/review/api/mine/edit", { reviewId, note: "x" }, "other@example.org")).status).toBe(403);

    // edit
    const e = await (await rev("/review/api/mine/edit", { reviewId, finalPaite: "Koilam na pai ding?", register: "spoken", note: "fixed spelling" })).json<{ changed: boolean }>();
    expect(e.changed).toBe(true);
    const row = await env.DB.prepare("SELECT final_paite, register, note FROM reviews WHERE id = ?1").bind(reviewId).first();
    expect(row).toEqual({ final_paite: "Koilam na pai ding?", register: "spoken", note: "fixed spelling" });
    const hist = await env.DB.prepare("SELECT old_final_paite FROM review_edits WHERE kind = 'sentence' AND ref_id = ?1").bind(reviewId).first<{ old_final_paite: string }>();
    expect(hist?.old_final_paite).toContain("Paite Where are you going?");
    expect((await rev("/review/api/mine/edit", { reviewId, finalPaite: "  " })).status).toBe(400);

    // notes
    const n = await (await rev("/review/api/mine/note", { reviewId, body: "Ask an elder about this." })).json<{ note: { id: number } }>();
    mine = await (await rev("/review/api/mine")).json<Mine>();
    const r2 = find(mine, "sentence", reviewId)!;
    expect(r2.notes.map((x) => x.body)).toEqual(["Ask an elder about this."]);
    expect(r2.edited).toBe(true);
    expect((await rev("/review/api/mine/note/delete", { id: n.note.id }, "other@example.org")).status).toBe(404);
    expect((await rev("/review/api/mine/note/delete", { id: n.note.id })).status).toBe(200);

    // once published, an edit to the line reopens its export range
    await env.DB.prepare("INSERT INTO exports (first_review_id, last_review_id, path, done) VALUES (?1, ?1, 'x', 1)").bind(reviewId).run();
    mine = await (await rev("/review/api/mine")).json<Mine>();
    const r3 = find(mine, "sentence", reviewId)!;
    expect(r3.published).toBe(true);
    expect(r3.undo).toBeNull();
    await rev("/review/api/mine/edit", { reviewId, finalPaite: "Koi lam na pai ding?" });
    const ex = await env.DB.prepare("SELECT done FROM exports WHERE first_review_id = ?1").bind(reviewId).first<{ done: number }>();
    expect(ex?.done).toBe(0);
  });

  it("lists every lane, and edits the review note in the others", async () => {
    await env.DB.prepare("INSERT INTO word_submissions (paite, english, phone_id, status, decided_at, decided_by) VALUES ('inn', 'house', 'p1', 'approved', datetime('now'), 'Rev@Example.org')").run();
    const w = await env.DB.prepare("INSERT INTO word_recordings (slug, word, phone_id, r2_key, mime, bytes, duration_ms, consent, status, reviewed_by, reviewed_at, review_note) VALUES ('inn', 'inn', 'p1', 'k-mine-1', 'audio/webm', 10, 1000, 'open', 'accepted', 'rev@example.org', datetime('now'), 'clear') RETURNING id").first<{ id: number }>();
    const mine = await (await rev("/review/api/mine")).json<Mine>();
    expect(mine.items.some((x) => x.kind === "word" && x.text === "house")).toBe(true);
    const wr = find(mine, "wordrec", w!.id)!;
    expect(wr.note).toBe("clear");
    expect(wr.undo?.path).toBe("/review/api/recordings/words/undo");
    expect((await rev("/review/api/mine/review-note", { kind: "wordrec", id: w!.id, note: "clear, a little quiet" })).status).toBe(200);
    expect((await env.DB.prepare("SELECT review_note FROM word_recordings WHERE id = ?1").bind(w!.id).first<{ review_note: string }>())?.review_note).toBe("clear, a little quiet");
    expect((await rev("/review/api/mine/review-note", { kind: "wordrec", id: w!.id, note: "x" }, "other@example.org")).status).toBe(403);
    expect((await rev("/review/api/mine/note", { kind: "wordrec", id: w!.id, body: "check the tone" })).status).toBe(200);
    expect((await rev("/review/api/mine/note", { kind: "wordrec", id: w!.id, body: "mine" }, "other@example.org")).status).toBe(403);
    expect((await rev("/review/api/mine/note", { kind: "nope", id: 1, body: "x" })).status).toBe(400);
  });

  it("needs a reviewer", async () => {
    expect((await rev("/review/api/mine", undefined, null)).status).toBe(401);
  });
});
