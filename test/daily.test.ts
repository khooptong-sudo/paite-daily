import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import wrangler from "../wrangler.jsonc?raw";
import wotdJs from "../public/wotd.js?raw";
import learnJs from "../public/learn.js?raw";
import proverbsSrc from "../src/proverbs.ts?raw";
import { addSentences, call, fakeDeps } from "./helpers";

const at = (iso: string) => fakeDeps({ now: () => Date.parse(iso) });
const get = async (iso: string) => { const r = await call("/api/daily", {}, at(iso)); return { r, j: (await r.json()) as any }; };

let n = 0;
async function verified(english: string, paite: string, decision = "accept", undone = false) {
  const [sid] = await addSentences(english);
  const a = await env.DB.prepare("INSERT INTO answers (sentence_id, phone_id, paite, register, status) VALUES (?1, 'p', ?2, 'both', 'accepted') RETURNING id").bind(sid, paite).first<{ id: number }>();
  const r = await env.DB.prepare("INSERT INTO reviews (sentence_id, reviewer_email, decision, accepted_answer_id, final_paite, undone_at) VALUES (?1, 'rev@example.org', ?4, ?2, ?3, ?5) RETURNING id").bind(sid, a!.id, paite, decision, undone ? "2026-01-01" : null).first<{ id: number }>();
  return { sid, rid: r!.id };
}
async function clip(v: { sid: number; rid: number }) {
  const r = await env.DB.prepare("INSERT INTO recordings (review_id, sentence_id, paite, phone_id, contributor_name, r2_key, mime, bytes, duration_ms, consent, status) VALUES (?1, ?2, 'x', ?3, null, ?4, 'audio/webm', 4000, 2500, 'CC-BY-4.0', 'accepted') RETURNING id").bind(v.rid, v.sid, "ph" + ++n, "k/" + n).first<{ id: number }>();
  return r!.id;
}
const proverb = (paite: string, english: string, status = "live") => env.DB.prepare("INSERT INTO proverbs (kind, paite, english, entered_from, status) VALUES ('proverb', ?1, ?2, 'pai2en', ?3)").bind(paite, english, status).run();

describe("/api/daily", () => {
  it("empty tables: 200, word set, saying and sentence null, public cache, no session", async () => {
    const { r, j } = await get("2026-12-08T06:00Z");
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("public, max-age=300");
    expect(j.date).toBe("2026-12-08");
    expect(j.word.paite).toBeTruthy();
    expect(j.word.href).toBe("https://paite.lamkalabs.com/daily#word");
    expect(j.saying).toBeNull();
    expect(j.sentence).toBeNull();
  });

  it("same IST day gives the same items, the next day changes the word", async () => {
    for (let i = 0; i < 4; i++) { await proverb(`Pau ${i}`, `Meaning ${i}`); await verified(`English line number ${i} here`, `Paite line number ${i} here`); }
    const a = await get("2026-12-07T18:31Z"), b = await get("2026-12-08T18:29Z"), c = await get("2026-12-08T18:31Z");
    expect(a.j).toEqual(b.j);
    expect(c.j.date).toBe("2026-12-09");
    expect(c.j.word.paite).not.toBe(a.j.word.paite);
    expect(c.j.saying.paite).not.toBe(a.j.saying.paite);
  });

  it("saying is only from live proverbs", async () => {
    await proverb("Pending one", "Hidden a", "pending");
    await proverb("Open one", "Hidden b", "open");
    expect((await get("2026-12-08T06:00Z")).j.saying).toBeNull();
    await proverb("Live one", "It means this");
    const s = (await get("2026-12-08T06:00Z")).j.saying;
    expect(s).toMatchObject({ paite: "Live one", english: "It means this" });
  });

  it("sentence is only from verified pairs, 3 to 12 words, and prefers a recorded one", async () => {
    await verified("Rejected line here now", "Paite rejected line now", "reject");
    await verified("Undone line here now", "Paite undone line now", "accept", true);
    await verified("Too short", "Pa tawm");
    expect((await get("2026-12-08T06:00Z")).j.sentence).toBeNull();
    for (let i = 0; i < 5; i++) await verified(`Plain english line ${i} here`, `Plain paite line ${i} here`);
    const v = await verified("Recorded english line here", "Recorded paite line here");
    const id = await clip(v);
    for (const d of ["2026-12-08", "2026-12-09", "2026-12-10"]) {
      const s = (await get(d + "T06:00Z")).j.sentence;
      expect(s).toMatchObject({ id: v.sid, paite: "Recorded paite line here", audio: `/audio/${id}` });
    }
  });
});

describe("/daily", () => {
  it("renders the shell, the three anchors and the scripts, and is worker-first", async () => {
    const r = await call("/daily");
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain("dtop");
    for (const id of ["word", "saying", "sentence"]) expect(html).toContain(`id="${id}"`);
    expect(html).toContain('<script src="/sharecard.js">');
    expect(html).toContain('<script src="/daily.js">');
    expect(wrangler).toMatch(/"run_worker_first":[^\]]*"\/daily"/);
  });
});

describe("where people find it", () => {
  it("links to the cards from the word box, the proverbs page and the finished lesson", () => {
    expect(wotdJs).toContain("/daily#word");
    expect(proverbsSrc).toContain("/daily#saying");
    expect(learnJs).toContain("/daily#sentence");
    expect(learnJs).toContain("Share today's lesson");
  });
});
