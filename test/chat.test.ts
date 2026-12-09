import { describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { buildScenes, forgetPairsCache, matchChat, recordWant, wantedLines } from "../src/chat";
import { addSentences, call, PHONE_A } from "./helpers";

/** A sentence with an accepted answer, sitting at status verified. */
async function verified(english: string, paite: string) {
  const [id] = await addSentences(english);
  const a = await env.DB.prepare("INSERT INTO answers (sentence_id, paite, register, phone_id) VALUES (?1, ?2, 'both', ?3) RETURNING id")
    .bind(id, paite, PHONE_A)
    .first<{ id: number }>();
  await env.DB
    .prepare("INSERT INTO reviews (sentence_id, reviewer_email, decision, accepted_answer_id) VALUES (?1, 'rev@example.org', 'accept', ?2)")
    .bind(id, a!.id)
    .run();
  await env.DB.prepare("UPDATE sentences SET status = 'verified' WHERE id = ?1").bind(id).run();
  return id!;
}

describe("chat scenes", () => {
  it("builds a scene only from reviewed pairs", async () => {
    await verified("Good morning.", "Zingpha.");
    await verified("How are you?", "Na dam hia?");
    await verified("I am fine, thank you.", "Ka dam e, kipak");
    await verified("What is your name?", "Na min bang a?");
    await verified("My name is Lalmuan.", "Ka min Lalmuan ahi.");
    const [greet] = await buildScenes(env);
    expect(greet.turns.map((t) => t.paite)).toEqual(["Zingpha.", "Na dam hia?", "Ka dam e, kipak", "Na min bang a?", "Ka min Lalmuan ahi."]);
    expect(greet.turns.map((t) => t.side)).toEqual(["they", "me", "they", "me", "they"]);
  });

  it("skips a line with no reviewed pair, and hides a scene left too thin", async () => {
    await verified("Good morning.", "Zingpha.");
    await verified("How are you?", "Na dam hia?");
    expect(await buildScenes(env)).toEqual([]);
  });

  it("never shows an untranslated or either-or line", async () => {
    await verified("Good morning.", "Good morning.");
    await verified("How are you?", "Na dam hia? / Na dam diam?");
    await verified("I am fine, thank you.", "Ka dam e, kipak");
    expect(await buildScenes(env)).toEqual([]);
  });
});

describe("chat match", () => {
  it("returns the pair for an exact line", async () => {
    await verified("How much does this cost?", "Hiai bangzah man a?");
    expect(await matchChat(env, "how much does this cost")).toMatchObject({ paite: "Hiai bangzah man a?", score: 1 });
  });

  it("carries the newest accepted recording of the line, and none while it is pending", async () => {
    const id = await verified("Where is the market?", "Dawl koiah a om a?");
    const review = (await env.DB.prepare("SELECT id FROM reviews WHERE sentence_id = ?1").bind(id).first<{ id: number }>())!.id;
    const rec = (status: string, key: string) => env.DB.prepare(
      "INSERT INTO recordings (review_id, sentence_id, paite, phone_id, r2_key, mime, bytes, duration_ms, consent, status) VALUES (?1, ?2, 'x', ?3, ?4, 'audio/webm', 1, 1000, 'cc-by-4.0', ?5) RETURNING id",
    ).bind(review, id, "phone-" + key, key, status).first<{ id: number }>();
    await rec("pending", "a");
    expect((await matchChat(env, "where is the market"))?.audio).toBeUndefined();
    const accepted = (await rec("accepted", "b"))!.id;
    forgetPairsCache(); // the pairs are cached for a few minutes
    expect((await matchChat(env, "where is the market"))?.audio).toBe(accepted);
  });

  it("matches on the words that carry meaning", async () => {
    await verified("How much does this cost?", "Hiai bangzah man a?");
    await verified("How far is the town?", "Khua bangchi tuk a gamla ahia?");
    expect((await matchChat(env, "how much is this"))?.paite).toBe("Hiai bangzah man a?");
    expect((await matchChat(env, "how far is the town"))?.paite).toBe("Khua bangchi tuk a gamla ahia?");
  });

  it("says nothing rather than guessing", async () => {
    await verified("How much does this cost?", "Hiai bangzah man a?");
    expect(await matchChat(env, "where is the market")).toBeNull();
    expect(await matchChat(env, "the")).toBeNull();
    expect(await matchChat(env, "   ")).toBeNull();
  });

  it("does not answer a question with its statement, or drop a not", async () => {
    await verified("I am hungry.", "Ka gil kial.");
    await verified("I am tired.", "Ka chim hi.");
    expect(await matchChat(env, "are you hungry")).toBeNull();
    expect(await matchChat(env, "I am not tired")).toBeNull();
    expect((await matchChat(env, "I am hungry"))?.paite).toBe("Ka gil kial.");
  });

  it("ignores pairs that were never accepted, and unverified sentences", async () => {
    await addSentences("Where is the market?");
    expect(await matchChat(env, "where is the market")).toBeNull();
  });
});

describe("wanted lines", () => {
  it("counts repeats of the same wording once per entry", async () => {
    expect(await recordWant(env, "Where is the market?")).toBe(true);
    expect(await recordWant(env, "  where is the MARKET?  ")).toBe(true);
    const row = await env.DB.prepare("SELECT english, ask_count FROM chat_wants").first<{ english: string; ask_count: number }>();
    expect(row!.ask_count).toBe(2);
    expect(row!.english).toBe("Where is the market?");
  });

  it("drops a wanted line once it is in the corpus", async () => {
    await recordWant(env, "Where is the market?");
    expect(await wantedLines(env)).toEqual([{ english: "Where is the market?", ask_count: 1 }]);
    await addSentences("Where is the market?");
    expect(await wantedLines(env)).toEqual([]);
  });

  it("rejects an empty or wordless ask", async () => {
    expect(await recordWant(env, "")).toBe(false);
    expect(await recordWant(env, "??!")).toBe(false);
    expect(await recordWant(env, 42)).toBe(false);
  });
});

describe("chat endpoints", () => {
  it("serves scenes and matches without a session", async () => {
    await verified("Good morning.", "Zingpha.");
    await verified("How are you?", "Na dam hia?");
    await verified("I am fine, thank you.", "Ka dam e, kipak");
    const scenes = (await (await call("/api/chat/scenes")).json()) as { scenes: { turns: unknown[] }[] };
    expect(scenes.scenes[0].turns).toHaveLength(3);
    const m = (await (await call("/api/chat/match?q=good%20morning")).json()) as { match: { paite: string } };
    expect(m.match.paite).toBe("Zingpha.");
  });

  it("records a wanted line and refuses rubbish", async () => {
    expect((await call("/api/chat/want", { method: "POST", body: JSON.stringify({ q: "Where is the market?" }) })).status).toBe(200);
    expect((await call("/api/chat/want", { method: "POST", body: JSON.stringify({ q: "" }) })).status).toBe(400);
  });
  it("shows the reviewer's correction, not the contributor's original", async () => {
    const [sid] = await addSentences("Where is the school?");
    const a = await env.DB.prepare("INSERT INTO answers (sentence_id, phone_id, paite, register, status) VALUES (?1, 'p', 'Sikul koiah a om', 'both', 'accepted') RETURNING id").bind(sid).first<{ id: number }>();
    await env.DB.prepare("INSERT INTO reviews (sentence_id, reviewer_email, decision, accepted_answer_id, final_paite) VALUES (?1, 'rev@example.org', 'accept', ?2, 'Sikul koiah a om ahia?')").bind(sid, a!.id).run();
    await env.DB.prepare("UPDATE sentences SET status = 'verified' WHERE id = ?1").bind(sid).run();
    expect((await matchChat(env, "where is the school"))?.paite).toBe("Sikul koiah a om ahia?");
  });
});
