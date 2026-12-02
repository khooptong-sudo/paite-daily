import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { fold, searchDictionary } from "../src/dictionary";
import data from "../src/dictionary.json";
import { call, fakeDeps } from "./helpers";

// The dictionary search on the Word of the Day panel (src/dictionary.ts, public/wotd.js).
type Res = { results: { paite: string; english: string; type: string | null; from: string }[] };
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
});
