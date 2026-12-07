import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { allEntryKeys, entryByKey } from "../src/dictionary";
import { forgetEdits } from "../src/dictionaryedits";
import { loadCollections, renderCollections } from "../src/collections";
import { dictionaryItems, syncDictionarySources, syncSiteSources } from "../src/kbsite";
import { NOW } from "./helpers";

const keys = allEntryKeys();
const pckKey = keys.find((k) => k.startsWith("pck|") && entryByKey(k)!.senses.length > 1)!;
const enKey = keys.find((k) => k.startsWith("en|"))!;
const count = async (w = "1=1") => (await env.WIKI.prepare(`SELECT COUNT(*) AS n FROM kb_sources WHERE ${w}`).first<{ n: number }>())!.n;
async function edit(entry: string, head: string, senses: unknown[], hidden = 0) {
  await env.DB.prepare("INSERT OR REPLACE INTO dictionary_edits (entry, head, senses, hidden, edited_by, edited_at) VALUES (?1, ?2, ?3, ?4, 'rev@example.org', 1)").bind(entry, head, JSON.stringify(senses), hidden).run();
  forgetEdits();
}

describe("dictionary in the wiki", () => {
  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM dictionary_edits").run();
    await env.WIKI.prepare("DELETE FROM kb_chunks").run();
    await env.WIKI.prepare("DELETE FROM kb_sources").run();
    forgetEdits();
  });

  it("dictionaryItems: one item per headword group, merged senses, right key/title/url", async () => {
    const items = await dictionaryItems(env, NOW);
    expect(items.length).toBeGreaterThan(20000);
    expect(new Set(items.map((i) => i.siteKey)).size).toBe(items.length);
    const p = entryByKey(pckKey)!, e = entryByKey(enKey)!;
    const pi = items.find((i) => i.siteKey === `dict:pck:${p.slug}`)!;
    expect(pi.title).toBe(`${p.head} — Paite–English Dictionary`);
    expect(pi.url).toBe(`/dictionary/${p.slug}`);
    const t = pi.text.split("\n");
    expect(t[0]).toBe(`Paite word: ${p.head}`);
    expect(t.filter((l) => l.startsWith("Meaning: ")).length).toBe(p.senses.length);
    expect(t[t.length - 1]).toBe("Source: Paite English Dictionary app, used with its author's permission");
    const ei = items.find((i) => i.siteKey === `dict:en:${e.slug}`)!;
    expect(ei.text.split("\n")[0]).toBe(`English word: ${e.head}`);
    expect(ei.text).toContain("In Paite: ");
  });

  it("uses a reviewer's edit and leaves out a hidden entry", async () => {
    const p = entryByKey(pckKey)!, e = entryByKey(enKey)!;
    await edit(pckKey, p.head, [{ text: "zebra-edited meaning", type: "n." }]);
    await edit(enKey, e.head, [], 1);
    const items = await dictionaryItems(env, NOW);
    expect(items.find((i) => i.siteKey === `dict:pck:${p.slug}`)!.text).toContain("Meaning: zebra-edited meaning (n.)");
    expect(items.some((i) => i.siteKey === `dict:en:${e.slug}`)).toBe(false);
  });

  it("syncDictionarySources: permission, not exportable; second run no-op; an edit updates one item; syncSiteSources ignores dict:", async () => {
    const first = await syncDictionarySources(env, NOW, 100_000);
    expect(first!.added).toBe(first!.total);
    expect(first!.left).toBe(0);
    const { results } = await env.WIKI.prepare("SELECT DISTINCT kind, status, trust, rights, rights_note, exportable, added_by, decided_by FROM kb_sources").all<any>();
    expect(results).toEqual([{ kind: "site", status: "approved", trust: 1, rights: "permission", rights_note: "Paite English Dictionary app, used with its author's permission", exportable: 0, added_by: "site", decided_by: "site" }]);
    expect(await syncDictionarySources(env, NOW + 1000, 100_000)).toBeNull();
    expect(await syncSiteSources(env, NOW + 2000)).toBeNull();
    expect(await count()).toBe(first!.total);

    const p = entryByKey(pckKey)!;
    await edit(pckKey, p.head, [{ text: "changed meaning", type: null }]);
    expect(await syncDictionarySources(env, NOW + 3000, 100_000)).toEqual({ added: 0, changed: 1, removed: 0, total: first!.total, left: 0 });
    // hiding an entry removes only that source
    await edit(pckKey, p.head, [], 1);
    expect(await syncDictionarySources(env, NOW + 4000, 100_000)).toEqual({ added: 0, changed: 0, removed: 1, total: first!.total - 1, left: 0 });
  }, 120_000);

  it("a per-run cap inserts at most that many and reports left", async () => {
    const r = await syncDictionarySources(env, NOW, 3);
    expect(r!.added).toBe(3);
    expect(r!.left).toBe(r!.total - 3);
    expect(await count()).toBe(3);
    const r2 = await syncDictionarySources(env, NOW + 1, 3);
    expect(r2!.added).toBe(3);
    expect(r2!.left).toBe(r!.total - 6);
    expect(await count()).toBe(6);
  });

  it("collections export contains no dict: source", async () => {
    await syncDictionarySources(env, NOW, 5);
    const data = await loadCollections(env);
    expect(JSON.stringify(renderCollections(data))).not.toContain("Paite–English Dictionary");
    expect(data.sources ?? []).toHaveLength(0);
  });
});
