import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { fakeDeps } from "./helpers";
import { createApp } from "../src/index";
import { forgetStyleCache } from "../src/laigelhdan";

const pending: Promise<unknown>[] = [];
const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); }, passThroughOnException: () => {} } as unknown as ExecutionContext;
const app = createApp(fakeDeps());
const call = async (path: string) => { const r = await app(new Request(`https://paite.lamkalabs.com${path}`), env, ctx); await Promise.all(pending.splice(0)); return r; };
const blocks = (html: string) => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const ld = async (path: string) => { const t = await (await call(path)).text(); const b = blocks(t); expect(b.length).toBe(1); return JSON.parse(b[0]); };

beforeEach(async () => {
  await env.DB.batch(["style_examples", "style_rules"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
  forgetStyleCache();
});

describe("structured data", () => {
  it("home is a WebSite with a dictionary search action", async () => {
    const j = await ld("/");
    expect(j["@type"]).toBe("WebSite");
    expect(j.potentialAction.target).toBe("https://paite.lamkalabs.com/dictionary?q={search_term_string}");
    expect((await (await call("/dictionary?q=tui")).text())).toContain("tui");
  });
  it("/dictionary is a DefinedTermSet", async () => { expect((await ld("/dictionary"))["@type"]).toBe("DefinedTermSet"); });
  it("a word page is a DefinedTerm in Paite", async () => {
    const j = await ld("/dictionary/tui");
    expect(j["@type"]).toBe("DefinedTerm");
    expect(j.name.toLowerCase()).toBe("tui");
    expect(j.inDefinedTermSet.url).toBe("https://paite.lamkalabs.com/dictionary");
    expect(j.url).toBe("https://paite.lamkalabs.com/dictionary/tui");
    const t = await (await call("/dictionary/tui")).text();
    expect(t).toMatch(/<h1 lang="pck">/);
  });
  it("a word whose meaning contains </script> cannot break out", async () => {
    await env.DB.prepare("INSERT INTO glossary (paite, english, note, hidden, created_at) VALUES ('Zzkword', 'x</script><img src=x>', '', 0, 1)").run();
    const t = await (await call("/dictionary/zzkword")).text();
    expect(blocks(t).length).toBe(1);
    const j = JSON.parse(blocks(t)[0]);
    expect(j.description).toContain("</script>");
    expect(blocks(t)[0]).not.toContain("</script");
  });
  it("a 404 word page has no JSON-LD and is not cached", async () => {
    const r = await call("/dictionary/zzqxjvk");
    expect(r.status).toBe(404);
    expect(blocks(await r.text()).length).toBe(0);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect((await call("/dictionary/zzqxjvk")).headers.get("x-edge-cache")).toBeNull();
  });
  it("proverbs is a CollectionPage with a description and lang=pck on a proverb", async () => {
    await env.DB.prepare("INSERT INTO proverbs (kind, paite, english, entered_from, status) VALUES ('proverb', 'Tui ki ngai', 'Water is wanted', 'pai2en', 'live')").run();
    const t = await (await call("/proverbs")).text();
    expect(t).toContain('<b class="w" lang="pck">Tui ki ngai</b>');
    expect(JSON.parse(blocks(t)[0])["@type"]).toBe("CollectionPage");
    expect(t).toContain('<meta name="description" content="Paite proverbs and idioms (Pau Upa)');
  });
  it("a Laigelhdan rule is a LearningResource", async () => {
    await env.DB.prepare("INSERT INTO style_rules (slug, title, title_en, body, summary_en, author, source, source_date, consent, consent_note, status, notes, ord, reviewed_at, created_by, created_at, updated_at) VALUES ('lou', 'LOU </script><b>', 'x', 'Lou a hoih.', 'Short.', 'Pa Test', 'src', '2026-12-02', 'given', 'ok', 'approved', '', 1, 1, 'r@example.org', 1, 1)").run();
    forgetStyleCache();
    const t = await (await call("/laigelhdan/lou")).text();
    expect(blocks(t).length).toBe(1);
    const j = JSON.parse(blocks(t)[0]);
    expect(j["@type"]).toBe("LearningResource");
    expect(j.license).toBe("https://creativecommons.org/licenses/by/4.0/");
    expect(j.name).toBe("LOU </script><b>");
    expect(blocks(t)[0]).not.toContain("</script");
  });
});

describe("/llms.txt", () => {
  it("is served as plain text", async () => {
    const r = await env.ASSETS.fetch("https://paite.lamkalabs.com/llms.txt");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toMatch(/^text\/plain/);
    const t = await r.text();
    expect(t.startsWith("# Paite Daily")).toBe(true);
    expect(t).toContain("/dictionary");
    expect(t).toContain("https://github.com/khooptong-sudo/paite-open-language-data");
  });
});

describe("word page edge cache", () => {
  it("the second request is served from the cache; a query string is not", async () => {
    const first = await call("/dictionary/water");
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("public, max-age=600");
    const body = await first.text();
    const second = await call("/dictionary/water");
    expect(second.headers.get("x-edge-cache")).toBe("hit");
    expect(second.headers.get("cache-control")).toBe("public, max-age=600");
    expect(await second.text()).toBe(body);
    expect((await call("/dictionary/water?x=1")).headers.get("x-edge-cache")).toBeNull();
  });
});
