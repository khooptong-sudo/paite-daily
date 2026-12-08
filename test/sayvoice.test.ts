import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { expireVoice } from "../src/sayvoice";
import { addSentences, call, fakeDeps, makeAccount, NOW, PHONE_A, PHONE_B, session } from "./helpers";

const REV = fakeDeps({ verifyReviewer: async () => "rev@example.org" });
const CLIP = new Uint8Array(4000).fill(7);
const DAY = 86_400_000;

async function voice(phone: string, init: { headers?: Record<string, string>; body?: BodyInit; account?: string; q?: string; noSession?: boolean } = {}) {
  return call("/api/say/voice" + (init.q ?? ""), { method: "POST", body: init.body ?? CLIP, session: init.noSession ? undefined : await session(phone), account: init.account ?? false,
    headers: { "content-type": "audio/webm", "X-Duration": "3000", ...init.headers } });
}
const row = () => env.DB.prepare("SELECT * FROM say_voice ORDER BY id DESC").first<any>();
const rev = (path: string, body?: unknown) => call(path, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }, REV);

describe("voice questions: upload", () => {
  it("refuses bad requests", async () => {
    expect((await voice(PHONE_A, { noSession: true })).status).toBe(401);
    expect((await voice(PHONE_A, { headers: { Origin: "https://evil.example" } })).status).toBe(403);
    expect((await voice(PHONE_A, { headers: { "content-type": "audio/wav" } })).status).toBe(415);
    expect((await voice(PHONE_A, { headers: { "X-Duration": "20001" } })).status).toBe(400);
    expect((await voice(PHONE_A, { headers: { "X-Duration": "999" } })).status).toBe(400);
    expect((await voice(PHONE_A, { body: new Uint8Array(100) })).status).toBe(400);
    expect((await voice(PHONE_A, { body: new Uint8Array(1_000_001) })).status).toBe(413);
    expect(await env.DB.prepare("SELECT count(*) AS n FROM say_voice").first()).toEqual({ n: 0 });
  });
  it("stores an R2 object and a pending row; 4th in 24 h is refused", async () => {
    const r = await voice(PHONE_A);
    expect(r.status).toBe(200);
    const id = ((await r.json()) as any).id;
    const x = await row();
    expect(x).toMatchObject({ id, status: "pending", phone_id: PHONE_A, writer_id: null, email_me: 0, duration_ms: 3000 });
    expect(x.r2_key).toMatch(/^say\//);
    expect(await env.AUDIO.get(x.r2_key)).not.toBeNull();
    await voice(PHONE_A); await voice(PHONE_A);
    expect((await voice(PHONE_A)).status).toBe(429);
    expect((await voice(PHONE_B)).status).toBe(200);
  });
  it("writer_id always with an account; email_me only when asked, verified and signed in", async () => {
    const ok = await makeAccount({ email: "a@example.org" });
    const un = await makeAccount({ email: "b@example.org", verified: false });
    await voice(PHONE_A, { account: ok.cookie, q: "?email=1" });
    expect(await row()).toMatchObject({ email_me: 1, writer_id: expect.any(Number) });
    await voice(PHONE_A, { account: ok.cookie });
    expect((await row()).email_me).toBe(0);
    await voice(PHONE_B, { account: un.cookie, q: "?email=1" });
    expect((await row()).email_me).toBe(0);
    await voice(PHONE_B, { q: "?email=1" });
    expect(await row()).toMatchObject({ email_me: 0, writer_id: null });
  });
});

describe("voice questions: never public", () => {
  it("reviewer audio is for reviewers and pending rows only", async () => {
    await voice(PHONE_A);
    const x = await row();
    expect((await call(`/review/api/say-voice/${x.id}/audio`)).status).toBe(401);
    expect((await call("/review/api/say-voice")).status).toBe(401);
    expect((await call("/audio/" + x.id)).status).toBe(404);
    expect((await call("/" + x.r2_key)).status).not.toBe(200);
    const a = await rev(`/review/api/say-voice/${x.id}/audio`);
    expect(a.status).toBe(200);
    expect(a.headers.get("cache-control")).toBe("private, no-store");
    await rev(`/review/api/say-voice/${x.id}/decline`, {});
    expect((await rev(`/review/api/say-voice/${x.id}/audio`)).status).toBe(404);
    expect((await rev("/review/api/say-voice/999/audio")).status).toBe(404);
  });
});

describe("voice questions: review", () => {
  it("lists oldest first, with the count", async () => {
    await voice(PHONE_A); await voice(PHONE_B);
    const j = (await (await rev("/review/api/say-voice")).json()) as any;
    expect(j.waiting).toBe(2);
    expect(j.items[0].id).toBeLessThan(j.items[1].id);
  });
  it("write creates the request for the asker, deletes the audio, and matches at once", async () => {
    const ok = await makeAccount({ email: "a@example.org" });
    await voice(PHONE_A, { account: ok.cookie, q: "?email=1" });
    const x = await row();
    expect((await rev(`/review/api/say-voice/${x.id}/write`, { english: "1" })).status).toBe(400);
    expect((await rev(`/review/api/say-voice/${x.id}/write`, { english: "   " })).status).toBe(400);
    expect((await rev(`/review/api/say-voice/${x.id}/write`, { english: "I miss you" })).status).toBe(200);
    const v = await row();
    expect(v).toMatchObject({ status: "written", english: "I miss you", r2_key: null, reviewed_by: "rev@example.org" });
    expect(await env.AUDIO.get(x.r2_key)).toBeNull();
    const q = await env.DB.prepare("SELECT * FROM say_requests WHERE id = ?1").bind(v.request_id).first<any>();
    expect(q).toMatchObject({ english: "I miss you", phone_id: PHONE_A, writer_id: x.writer_id, email_me: 1 });
    expect((await rev(`/review/api/say-voice/${x.id}/write`, { english: "Again" })).status).toBe(404);
  });
  it("write links an existing open question; matching runs for that one", async () => {
    await call("/api/say/ask", { method: "POST", session: await session(PHONE_A), body: JSON.stringify({ english: "Thank you" }), account: false });
    await voice(PHONE_A);
    const x = await row();
    await rev(`/review/api/say-voice/${x.id}/write`, { english: "thank you" });
    expect(await env.DB.prepare("SELECT count(*) AS n FROM say_requests").first()).toEqual({ n: 1 });
    expect((await row()).request_id).toBe((await env.DB.prepare("SELECT id FROM say_requests").first<any>()).id);
    const [sid] = await addSentences("Thank you");
    await env.DB.prepare("UPDATE sentences SET status = 'verified' WHERE id = ?1").bind(sid).run();
    const a = await env.DB.prepare("INSERT INTO answers (sentence_id, phone_id, paite, register, status) VALUES (?1, 'p', 'Lungdam', 'both', 'accepted') RETURNING id").bind(sid).first<{ id: number }>();
    await env.DB.prepare("INSERT INTO reviews (sentence_id, reviewer_email, decision, accepted_answer_id, final_paite) VALUES (?1, 'rev@example.org', 'accept', ?2, 'Lungdam')").bind(sid, a!.id).run();
    await voice(PHONE_A);
    const y = await row();
    await rev(`/review/api/say-voice/${y.id}/write`, { english: "Thank you" });
    expect((await env.DB.prepare("SELECT answered_at FROM say_requests").first<any>()).answered_at).toBe(NOW);
  });
  it("decline deletes the audio", async () => {
    await voice(PHONE_A);
    const x = await row();
    expect((await rev(`/review/api/say-voice/${x.id}/decline`, {})).status).toBe(200);
    expect(await row()).toMatchObject({ status: "declined", r2_key: null });
    expect(await env.AUDIO.get(x.r2_key)).toBeNull();
    expect(await env.DB.prepare("SELECT count(*) AS n FROM say_requests").first()).toEqual({ n: 0 });
  });
});

describe("voice questions: mine", () => {
  it("shows pending and declined (once) for the caller only", async () => {
    await voice(PHONE_A); await voice(PHONE_A); await voice(PHONE_B);
    const [a1, a2] = (await env.DB.prepare("SELECT id FROM say_voice WHERE phone_id = ?1 ORDER BY id").bind(PHONE_A).all<{ id: number }>()).results;
    await rev(`/review/api/say-voice/${a2.id}/decline`, {});
    const get = async (p: string) => (await (await call("/api/say/mine", { session: await session(p), account: false })).json()) as any;
    expect((await get(PHONE_A)).voice.map((v: any) => v.status).sort()).toEqual(["declined", "pending"]);
    expect((await get(PHONE_A)).voice.map((v: any) => v.status)).toEqual(["pending"]);
    expect((await get(PHONE_B)).voice).toHaveLength(1);
    await rev(`/review/api/say-voice/${a1.id}/write`, { english: "Hello friend" });
    expect((await get(PHONE_A)).voice).toHaveLength(0);
  });
});

describe("voice questions: expiry and query plans", () => {
  it("expires pending rows after 30 days and deletes the object", async () => {
    await voice(PHONE_A);
    const x = await row();
    expect(await expireVoice(env, NOW + 29 * DAY)).toBe(0);
    expect(await expireVoice(env, NOW + 31 * DAY)).toBe(1);
    expect(await row()).toMatchObject({ status: "expired", r2_key: null });
    expect(await env.AUDIO.get(x.r2_key)).toBeNull();
  });
  it("every new query uses an index", async () => {
    const qs: [string, unknown[]][] = [
      ["SELECT id, created_at, duration_ms FROM say_voice WHERE status = 'pending' ORDER BY created_at LIMIT 20", []],
      ["SELECT count(*) FROM say_voice WHERE status = 'pending'", []],
      ["SELECT id, r2_key FROM say_voice WHERE status = 'pending' AND created_at < ?1 ORDER BY created_at LIMIT 50", [1]],
      ["SELECT count(*) FROM say_voice WHERE phone_id = ?1 AND created_at > ?2", ["p", 1]],
      ["SELECT count(*) FROM say_voice WHERE ip_hash = ?1 AND created_at > ?2", ["p", 1]],
      ["SELECT count(*) FROM say_requests WHERE ip_hash = ?1 AND created_at > ?2", ["p", 1]],
      ["SELECT id, status, created_at FROM say_voice WHERE (phone_id = ?1 OR writer_id = ?2) AND (status = 'pending' OR (status = 'declined' AND seen_at IS NULL)) ORDER BY id DESC LIMIT 20", ["p", 1]],
      ["SELECT id FROM say_requests WHERE phone_id = ?1 AND english_key = ?2 AND answered_at IS NULL", ["p", "k"]],
    ];
    for (const [q, b] of qs) {
      const plan = (await env.DB.prepare(`EXPLAIN QUERY PLAN ${q}`).bind(...b).all<{ detail: string }>()).results.map((r) => r.detail).join("\n");
      expect(plan, q).toMatch(/USING (COVERING )?INDEX|PRIMARY KEY/);
      expect(plan, q).not.toMatch(/SCAN say_(voice|requests)(?! USING)/);
    }
  });
});
