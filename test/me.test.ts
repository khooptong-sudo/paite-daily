import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { addSentences, call, makeAccount, PHONE_A, PHONE_B, session } from "./helpers";

describe("/api/me", () => {
  it("401 without a session", async () => {
    expect((await call("/api/me")).status).toBe(401);
  });

  it("counts total and reviewer-accepted answers for this phone only", async () => {
    const ids = await addSentences("One.", "Two.", "Three.");
    for (const id of ids) {
      await env.DB.prepare("INSERT INTO answers (sentence_id, phone_id, paite, register) VALUES (?1, ?2, 'x', 'both')").bind(id, PHONE_A).run();
    }
    await env.DB.prepare("INSERT INTO answers (sentence_id, phone_id, paite, register) VALUES (?1, ?2, 'y', 'both')").bind(ids[0], PHONE_B).run();
    await env.DB.prepare("UPDATE answers SET status = 'accepted' WHERE phone_id = ?1 AND sentence_id = ?2").bind(PHONE_A, ids[0]).run();
    await env.DB.prepare("UPDATE answers SET status = 'also_correct' WHERE phone_id = ?1 AND sentence_id = ?2").bind(PHONE_A, ids[1]).run();
    await env.DB.prepare("UPDATE answers SET status = 'rejected' WHERE phone_id = ?1 AND sentence_id = ?2").bind(PHONE_A, ids[2]).run();
    const r = await call("/api/me", { session: await session(PHONE_A) });
    expect(await r.json()).toEqual({ total: 3, verified: 2, words: 0, meanings: 0, links: 0, sayings: 0, recordings: 0, name: null, badge: null, streak: 0 });
  });


  it("counts each section apart: words, meanings and sayings", async () => {
    await env.DB.prepare("INSERT INTO word_submissions (paite, english, phone_id) VALUES ('Tui', 'Water', ?1), ('Mei', 'Fire', ?1), ('Ni', 'Sun', ?2)").bind(PHONE_A, PHONE_B).run();
    await env.DB.prepare("INSERT INTO word_submissions (paite, english, phone_id, source) VALUES ('Van', 'Sky', ?1, 'meaning')").bind(PHONE_A).run();
    const p = await env.DB.prepare("INSERT INTO proverbs (kind, english, entered_from, status) VALUES ('proverb', 'Haste makes waste.', 'en2pai', 'open') RETURNING id").first<{ id: number }>();
    await env.DB.prepare("INSERT INTO proverb_answers (proverb_id, paite, phone_id) VALUES (?1, 'x', ?2)").bind(p!.id, PHONE_A).run();
    await env.DB.prepare("INSERT INTO proverbs (kind, paite, english, entered_from, status, source, submitted_by) VALUES ('idiom', 'y', 'Break a leg.', 'pai2en', 'pending', 'contributed', ?1)").bind(PHONE_A).run();
    const r = await call("/api/me", { session: await session(PHONE_A) });
    expect(await r.json()).toMatchObject({ total: 0, words: 2, meanings: 1, sayings: 2 });
  });
});

describe("/api/me name", () => {
  it("is the newest non-blank name from verified work, else null", async () => {
    const ids = await addSentences("One.", "Two.", "Three.");
    const ins = (i: number, name: string, st: string) => env.DB.prepare("INSERT INTO answers (sentence_id, phone_id, paite, register, contributor_name, status) VALUES (?1, ?2, 'x', 'both', ?3, ?4)").bind(ids[i], PHONE_A, name, st).run();
    const me = async (p: string) => (await (await call("/api/me", { session: await session(p) })).json()) as { name: string | null };
    await ins(0, "Old", "accepted");
    expect((await me(PHONE_A)).name).toBe("Old");
    await ins(1, "Ann", "accepted");
    await ins(2, "  ", "accepted");
    expect((await me(PHONE_A)).name).toBe("Ann");
    expect((await me(PHONE_B)).name).toBeNull();
  });
});

describe("POST /api/name", () => {
  it("needs a session and an account, and changes nothing", async () => {
    expect((await call("/api/name", { method: "POST", body: JSON.stringify({ name: "Ann" }) })).status).toBe(401);
    const s = await session(PHONE_A);
    const anon = await call("/api/name", { method: "POST", body: JSON.stringify({ name: "Ann" }), session: s });
    expect(anon.status).toBe(401);
    expect(await anon.json()).toMatchObject({ error: "sign_in" });
    const ok = await call("/api/name", { method: "POST", body: JSON.stringify({ name: "Ann" }), session: s, headers: { Cookie: (await makeAccount({ name: "Zed" })).cookie } });
    expect(await ok.json()).toEqual({ ok: true });
    expect(await env.DB.prepare("SELECT count(*) AS n FROM writer_phones").first()).toEqual({ n: 0 });
  });

  it("the first send from a phone names the rows it left unnamed, and only its own; a second account does not re-link it", async () => {
    const ids = await addSentences("One.", "Two.");
    const ins = (sid: number, phone: string, name: string | null) => env.DB.prepare("INSERT INTO answers (sentence_id, phone_id, paite, register, contributor_name) VALUES (?1, ?2, 'x', 'both', ?3)").bind(sid, phone, name).run();
    await ins(ids[0], PHONE_A, null); await ins(ids[1], PHONE_A, "Tete"); await ins(ids[0], PHONE_B, null);
    await env.DB.prepare("INSERT INTO word_submissions (paite, english, phone_id) VALUES ('Tui', 'Water', ?1)").bind(PHONE_A).run();
    const ann = await makeAccount({ name: "Ann" }), bob = await makeAccount({ name: "Bob" });
    const send = (account: string, w: string) => call("/api/word", { method: "POST", session: undefined, body: JSON.stringify({ paite: w, english: "x" }), account, headers: { "X-Session": "" } });
    const sendFrom = async (phone: string, account: string, w: string) => call("/api/word", { method: "POST", session: await session(phone), body: JSON.stringify({ paite: w, english: "x" }), account });
    void send;
    expect((await sendFrom(PHONE_A, ann.cookie, "Mei")).status).toBe(200);
    expect(await env.DB.prepare("SELECT contributor_name AS n, writer_id AS w FROM answers WHERE phone_id = ?1 AND sentence_id = ?2").bind(PHONE_A, ids[0]).first()).toEqual({ n: "Ann", w: ann.id });
    expect(await env.DB.prepare("SELECT contributor_name AS n, writer_id AS w FROM word_submissions WHERE paite = 'Tui'").first()).toEqual({ n: "Ann", w: ann.id });
    // a name already given is left alone, and the other phone stays anonymous
    expect(await env.DB.prepare("SELECT count(*) AS n FROM answers WHERE contributor_name = 'Tete' AND writer_id IS NULL").first()).toEqual({ n: 1 });
    expect(await env.DB.prepare("SELECT count(*) AS n FROM answers WHERE contributor_name IS NULL").first()).toEqual({ n: 1 });
    // the new row carries the account's name and id
    expect(await env.DB.prepare("SELECT contributor_name AS n, writer_id AS w FROM word_submissions WHERE paite = 'Mei'").first()).toEqual({ n: "Ann", w: ann.id });
    // Bob sends from Ann's phone: the phone stays Ann's, nothing earlier is renamed, Bob's row is Bob's
    await ins(ids[1], PHONE_A, null);
    expect((await sendFrom(PHONE_A, bob.cookie, "Ni")).status).toBe(200);
    expect(await env.DB.prepare("SELECT writer_id AS w FROM writer_phones WHERE phone_id = ?1").bind(PHONE_A).first()).toEqual({ w: ann.id });
    expect(await env.DB.prepare("SELECT count(*) AS n FROM answers WHERE phone_id = ?1 AND contributor_name IS NULL").bind(PHONE_A).first()).toEqual({ n: 1 });
    expect(await env.DB.prepare("SELECT contributor_name AS n, writer_id AS w FROM word_submissions WHERE paite = 'Ni'").first()).toEqual({ n: "Bob", w: bob.id });
  });
});

describe("The first signed-in send backfills every table that carries a contributor name", () => {
  it("stamps NULL and blank names for this phone on all tables, never overwrites, never touches another phone", async () => {
    const sids = await addSentences("One.", "Two.", "Three.");
    await env.DB.prepare("DELETE FROM dictionary_fixes").run();
    const db = env.DB;
    for (const [i, sid] of sids.entries()) await db.prepare("INSERT INTO reviews (id, sentence_id, reviewer_email, decision) VALUES (?1, ?2, 'r@x.org', 'accept')").bind(i + 1, sid).run();
    for (const phone of [PHONE_A, PHONE_B]) {
      for (const [i, n] of [null, "", "Kept"].entries()) {
        await db.batch([
          db.prepare("INSERT INTO proverbs (kind, paite, english, entered_from, status, source, submitted_by, contributor_name) VALUES ('proverb', ?1, ?1, 'pai2en', 'pending', 'contributed', ?2, ?3)").bind(`p-${phone}-${n}`, phone, n),
          db.prepare("INSERT INTO proverb_answers (proverb_id, paite, phone_id, contributor_name) SELECT id, 'a', ?1, ?2 FROM proverbs LIMIT 1").bind(phone, n),
          db.prepare("INSERT INTO word_links (paite, other, kind, phone_id, contributor_name) VALUES (?1, 'o', 'same', ?2, ?3)").bind(`w-${n}`, phone, n),
          db.prepare("INSERT INTO dictionary_fixes (entry, head, suggestion, name, phone_id, created_at) VALUES ('e', 'h', 's', ?1, ?2, 1)").bind(n, phone),
          db.prepare("INSERT INTO recordings (review_id, sentence_id, paite, phone_id, contributor_name, r2_key, mime, bytes, duration_ms, consent) VALUES (?5, ?1, 'p', ?2, ?3, ?4, 'audio/webm', 1, 1, 'c')").bind(sids[i], phone, n, `r-${phone}-${n}`, i + 1),
          db.prepare("INSERT INTO word_recordings (slug, word, phone_id, contributor_name, r2_key, mime, bytes, duration_ms, consent) VALUES ('s', 'w', ?1, ?2, ?3, 'audio/webm', 1, 1, 'c')").bind(phone, n, `wr-${phone}-${n}`),
        ]);
      }
    }
    const ann = await makeAccount({ name: "Ann" });
    expect((await call("/api/word", { method: "POST", session: await session(PHONE_A), body: JSON.stringify({ paite: "Tui", english: "Water" }), account: ann.cookie })).status).toBe(200);
    const tables: [string, string, string][] = [["proverbs", "contributor_name", "submitted_by"], ["proverb_answers", "contributor_name", "phone_id"], ["word_links", "contributor_name", "phone_id"], ["dictionary_fixes", "name", "phone_id"], ["recordings", "contributor_name", "phone_id"], ["word_recordings", "contributor_name", "phone_id"]];
    for (const [t, col, phone] of tables) {
      const rows = (await db.prepare(`SELECT ${phone} AS p, ${col} AS n FROM ${t} ORDER BY id`).all<{ p: string; n: string | null }>()).results;
      expect(rows.filter((x) => x.p === PHONE_A).map((x) => x.n), t).toEqual(["Ann", "Ann", "Kept"]);
      expect(rows.filter((x) => x.p === PHONE_B).map((x) => x.n), t).toEqual([null, "", "Kept"]);
    }
    await db.prepare("DELETE FROM dictionary_fixes").run();
  });
});
