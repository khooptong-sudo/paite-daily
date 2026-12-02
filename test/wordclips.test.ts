import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { addSentences, call, fakeDeps, PHONE_A, session } from "./helpers";

type W = { head: string; lang: string; clip?: number | string };

// An accepted recording of a verified sentence.
async function clip(english: string, paite: string): Promise<number> {
  const [sid] = await addSentences(english);
  const a = await env.DB.prepare("INSERT INTO answers (sentence_id, phone_id, paite, register, status) VALUES (?1, 'p', ?2, 'both', 'accepted') RETURNING id").bind(sid, paite).first<{ id: number }>();
  const r = await env.DB.prepare("INSERT INTO reviews (sentence_id, reviewer_email, decision, accepted_answer_id, final_paite) VALUES (?1, 'rev@example.org', 'accept', ?2, ?3) RETURNING id").bind(sid, a!.id, paite).first<{ id: number }>();
  const rec = await env.DB.prepare("INSERT INTO recordings (review_id, sentence_id, paite, phone_id, r2_key, mime, bytes, duration_ms, consent, status) VALUES (?1, ?2, ?3, 'p', ?4, 'audio/webm', 10, 1000, 'CC-BY-4.0', 'accepted') RETURNING id").bind(r!.id, sid, paite, "k" + paite).first<{ id: number }>();
  return rec!.id;
}
const search = async (q: string) => (await (await call(`/api/dictionary?q=${q}&final=0`, {}, fakeDeps())).json<{ words: W[] }>()).words;

describe("play buttons from sentence recordings", () => {
  it("search results carry the shortest recorded sentence that has the word", async () => {
    await clip("Water is cold.", "Tui hawl thei lo.");
    const short = await clip("Water.", "Tui a nam.");
    const tui = (await search("tui")).find((w) => w.head === "Tui" && w.lang === "pck");
    expect(tui?.clip).toBe(short);
    expect((await search("water")).filter((w) => w.lang === "en").every((w) => w.clip === undefined)).toBe(true);
  });
  it("has no clip when nothing recorded says the word", async () => {
    await clip("Hello.", "Ka dam hi.");
    expect((await search("tui")).every((w) => w.clip === undefined)).toBe(true);
  });
  it("the word page shows a play button beside the headword, only when a clip exists", async () => {
    expect(await (await call("/dictionary/tui", {}, fakeDeps())).text()).not.toContain("dict-play-head");
    const id = await clip("Water.", "Tui a nam.");
    const html = await (await call("/dictionary/tui", {}, fakeDeps())).text();
    expect(html).toContain(`class="dict-play dict-play-head" data-audio="${id}"`);
    expect(html).toContain("in a sentence: Tui a nam.");
  });
  it("Word of the Day has a clip field (null with no recording)", async () => {
    const d = await (await call("/api/word-of-day", {}, fakeDeps())).json<{ clip: number | null }>();
    expect(d.clip).toBeNull();
  });
});

describe("recordings of the word itself", () => {
  const REV = fakeDeps({ verifyReviewer: async () => "rev@example.org" });
  const BLOB = new Uint8Array(4000).fill(7);
  const up = (qs: string, s?: string, headers: Record<string, string> = {}) => call(`/api/word-recordings?${qs}`, { method: "POST", session: s, body: BLOB,
    headers: { "content-type": "audio/webm", "X-Consent": "CC-BY-4.0", "X-Duration": "1500", ...headers } });
  const pending = async () => {
    expect((await up("slug=tui&word=Tui", await session(PHONE_A))).status).toBe(200);
    return (await env.DB.prepare("SELECT id FROM word_recordings").first<{ id: number }>())!.id;
  };

  it("needs a session, a real headword and consent", async () => {
    expect((await up("slug=tui&word=Tui")).status).toBe(401);
    const s = await session(PHONE_A);
    expect((await up("slug=zzqxj&word=zzqxj", s)).status).toBe(400);
    expect((await up("slug=tui&word=Other", s)).status).toBe(400);
    expect((await up("slug=tui&word=Tui", s, { "X-Consent": "" })).status).toBe(400);
    expect((await up("slug=tui&word=Tui", s, { "content-type": "video/mp4" })).status).toBe(400);
    expect(await env.DB.prepare("SELECT count(*) AS n FROM word_recordings").first()).toEqual({ n: 0 });
  });

  it("stores the clip as pending; the public gets it only after a reviewer accepts", async () => {
    const id = await pending();
    const row = await env.DB.prepare("SELECT slug, word, status, r2_key FROM word_recordings").first<{ slug: string; word: string; status: string; r2_key: string }>();
    expect(row).toMatchObject({ slug: "tui", word: "Tui", status: "pending" });
    expect(row!.r2_key).toMatch(/^words\/tui\/.+\.webm$/);
    expect((await call(`/audio/w/${id}`)).status).toBe(404);
    expect((await call("/review/api/recordings/words", {}, fakeDeps())).status).toBe(401);
    expect((await (await call("/review/api/recordings/words", {}, REV)).json<{ waiting: number }>()).waiting).toBe(1);
    expect((await call(`/review/api/recordings/words/audio?id=${id}`, {}, REV)).status).toBe(200);
    expect((await call("/review/api/recordings/words/decide", { method: "POST", body: JSON.stringify({ id, decision: "accept" }) }, REV)).status).toBe(200);
    expect(await env.DB.prepare("SELECT status, reviewed_by FROM word_recordings").first()).toEqual({ status: "accepted", reviewed_by: "rev@example.org" });
    const pub = await call(`/audio/w/${id}`);
    expect(pub.status).toBe(200);
    expect(pub.headers.get("cache-control")).toBe("public, max-age=86400");
    expect((await pub.arrayBuffer()).byteLength).toBe(4000);
  });

  it("the word page, search and Word of the Day play the accepted word", async () => {
    const id = await pending();
    await env.DB.prepare("UPDATE word_recordings SET status = 'accepted', contributor_name = 'Mang'").run();
    const html = await (await call("/dictionary/tui", {}, fakeDeps())).text();
    expect(html).toContain(`data-audio="w/${id}" aria-label="Hear “Tui”"`);
    expect(html).toContain("Said by Mang");
    expect(html).toContain("Record it too");
    const tui = (await search("tui")).find((w) => w.head === "Tui" && w.lang === "pck");
    expect(tui?.clip).toBe(`w/${id}`);
  });

  it("the word page offers the recorder, and plays nothing before a word is accepted", async () => {
    const html = await (await call("/dictionary/tui", {}, fakeDeps())).text();
    expect(html).toContain("Record this word");
    expect(html).not.toContain("dict-play-head");
  });
});
