import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { loadCollections, renderCollections, type CollectionsData } from "../src/collections";

const lines = (s: string) => s.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
const byPath = (d: CollectionsData) => Object.fromEntries(renderCollections(d).map((f) => [f.path, f]));

describe("collections export: proverbs, word pairs, translations", () => {
  beforeEach(async () => {
    await env.WIKI.prepare("DELETE FROM kb_chunks").run();
    await env.WIKI.prepare("DELETE FROM kb_sources").run();
    await env.DB.prepare("DELETE FROM books").run();
    await env.DB.prepare("DELETE FROM proverb_votes").run().catch(() => {});
    await env.DB.prepare("DELETE FROM proverb_reviews").run().catch(() => {});
    await env.DB.prepare("DELETE FROM proverb_skips").run().catch(() => {});
    await env.DB.prepare("DELETE FROM proverb_answers").run().catch(() => {});
    await env.DB.prepare("DELETE FROM proverbs").run();
    await env.DB.prepare("DELETE FROM word_links").run();
  });

  it("exports only reviewed proverbs with both sides, and only approved word pairs", async () => {
    await env.DB.prepare("INSERT INTO proverbs (kind, paite, english, explainer, entered_from, status) VALUES ('proverb', 'Ui in a ham', 'A dog bites', 'Meaning', 'pai2en', 'live')").run();
    await env.DB.prepare("INSERT INTO proverbs (kind, english, entered_from, status) VALUES ('idiom', 'Break a leg', 'en2pai', 'open')").run();
    await env.DB.prepare("INSERT INTO proverbs (kind, paite, english, entered_from, status) VALUES ('proverb', 'Hidden one', 'Hidden', 'pai2en', 'hidden')").run();
    await env.DB.prepare("INSERT INTO word_links (paite, other, kind, phone_id, status) VALUES ('hoih', 'pha', 'same', 'p1', 'approved'), ('sang', 'niam', 'opposite', 'p1', 'approved'), ('x', 'y', 'same', 'p1', 'pending')").run();
    const f = byPath(await loadCollections(env));
    const p = lines(f["proverbs/proverbs.jsonl"].content);
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({ kind: "proverb", paite: "Ui in a ham", english: "A dog bites", explainer: "Meaning", licence: "CC-BY-4.0" });
    const w = lines(f["words/same-opposite.jsonl"].content);
    expect(w.map((x) => [x.word, x.other, x.relation])).toEqual([["hoih", "pha", "same-meaning"], ["sang", "niam", "opposite"]]);
    expect(f["words/README.md"].content).toContain("2 pairs");
    expect(JSON.stringify(f)).not.toMatch(/Break a leg|Hidden one|"x"/);
  });

  it("marks a wiki source that translates another exported source", () => {
    const src = (id: number, language: string) => ({ id, kind: "article", title: `T${id}`, author: "A", publisher: null, year: "2020", url: null, language, rights: "permission", rights_note: null });
    const f = byPath({
      sources: [src(10, "pck"), src(11, "en"), src(12, "en")], chunks: [], books: [],
      translations: [{ source_id: 11, original_id: 10 }, { source_id: 12, original_id: 99 }],
    });
    const meta = Object.fromEntries(lines(f["wiki/sources.jsonl"].content).map((m) => [m.id, m.translation_of]));
    expect(meta).toEqual({ "wiki:10": null, "wiki:11": "wiki:10", "wiki:12": null });
  });
});
