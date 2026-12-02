import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { fold, searchDictionary } from "../src/dictionary";
import data from "../src/dictionary.json";
import { addSentences, call, fakeDeps } from "./helpers";

// The dictionary search on the Word of the Day panel (src/dictionary.ts, public/wotd.js).
type Res = { results: { paite: string; english: string; type: string | null; from: string }[]; sentences: { paite: string; english: string }[] };
const get = async (q: string) => (await (await call(`/api/dictionary?q=${encodeURIComponent(q)}`, {}, fakeDeps())).json()) as Res;

describe("dictionary search", () => {
  it("folds case, accents and apostrophes", () => {
    expect(fold("Pa'n")).toBe("pan");
    expect(fold("  Ká’n  hong ")).toBe("kan hong");
  });
  it("finds an English word, exact match first", () => {
    const hits = searchDictionary("water");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].english.toLowerCase()).toBe("water");
  });
  it("finds a Paite headword first, ignoring the apostrophe", () => {
    expect(searchDictionary("tui")[0].paite).toBe("Tui");
    expect(searchDictionary("tui")[0].english).toMatch(/water/);
    const [paite, english] = (data.entries as string[][]).find(([p, , , h]) => h === "p" && /^[A-Za-z]+['’][a-z]+$/.test(p))!;
    expect(searchDictionary(paite.replace("’", "'")).some((h) => h.paite === paite && h.english === english)).toBe(true);
    expect(searchDictionary(paite.replace(/['’]/, "")).some((h) => h.paite === paite && h.english === english)).toBe(true);
  });
  it("keeps Paite and English the right way round in both halves", () => {
    const rows = data.entries as string[][];
    expect(rows.find(([p, , , h]) => h === "p" && p === "Tui")![1]).toMatch(/water/);
    expect(rows.find(([, e, , h]) => h === "e" && e === "Water")![0]).toMatch(/^Tui/);
    expect(rows.some(([, , t]) => /\.$/.test(t))).toBe(false);
  });
  it("searches phrases and returns nothing for nothing", () => {
    const [, english] = (data.entries as string[][]).find(([, e, , h]) => h === "e" && / /.test(e))!;
    expect(searchDictionary(english).some((h) => h.english === english)).toBe(true);
    expect(searchDictionary("   ")).toEqual([]);
    expect(searchDictionary("zzqqxxjj")).toEqual([]);
  });
  it("answers on /api/dictionary, with community glossary words too", async () => {
    await env.DB.prepare("INSERT INTO glossary (paite, english, note, hidden, created_at) VALUES ('Zingsangkhua', 'tomorrow morning test', 'a test word', 0, 1)").run();
    const d = await get("tomorrow morning test");
    expect(d.results.some((h) => h.paite === "Zingsangkhua" && h.from === "glossary")).toBe(true);
    expect((await get("water")).results[0].from).toBe("dictionary");
    expect((await get("")).results).toEqual([]);
  });
  it("shows verified community sentences that use the word or phrase", async () => {
    const verified = async (english: string, paite: string) => {
      const [sid] = await addSentences(english);
      const a = await env.DB.prepare("INSERT INTO answers (sentence_id, paite, register, phone_id, status) VALUES (?1, ?2, 'both', 'p', 'accepted') RETURNING id").bind(sid, paite).first<{ id: number }>();
      await env.DB.prepare("INSERT INTO reviews (sentence_id, reviewer_email, decision, accepted_answer_id, final_paite, register) VALUES (?1, 'rev@example.org', 'accept', ?2, ?3, 'spoken')").bind(sid, a!.id, paite).run();
      await env.DB.prepare("UPDATE sentences SET status = 'verified' WHERE id = ?1").bind(sid).run();
      return sid;
    };
    await verified("Good morning, grandmother.", "Zingkhang hoih, pi.");
    const [unchecked] = await addSentences("Good morning, everyone.");
    await env.DB.prepare("INSERT INTO answers (sentence_id, paite, register, phone_id, status) VALUES (?1, 'Zingkhang hoih, mi theng.', 'both', 'p', 'new')").bind(unchecked).run();
    const en = await get("good morning");
    expect(en.sentences).toEqual([{ paite: "Zingkhang hoih, pi.", english: "Good morning, grandmother." }]);
    expect((await get("zingkhang hoih")).sentences.length).toBe(1);
    expect((await get("morning grandmother")).sentences.length).toBe(1); // every word, not in a row
    expect((await get("orning")).sentences.length).toBe(0); // not inside a word
  });
});
