import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { fakeDeps } from "./helpers";
import { createApp } from "../src/index";
import { forgetStyleCache } from "../src/laigelhdan";
import { dictionarySlugs } from "../src/dictionarypage";

const app = createApp(fakeDeps());
const call = (path: string, e: any = env) => app(new Request(`https://paite.lamkalabs.com${path}`), e);
const text = async (path: string, e: any = env) => (await call(path, e)).text();
const blocks = (html: string) => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const count = (html: string, needle: string) => html.split(needle).length - 1;
const OLD_PAGES = ["/", "/dictionary", "/books", "/writings", "/wiki", "/proverbs", "/same-opposite", "/glossary", "/listen", "/learn", "/say", "/try", "/new-words", "/laigelhdan", "/groups", "/groups/schools", "/groups/clans", "/events", "/teach", "/elder", "/la", "/contributors"];

async function proverb(paite: string | null, english: string | null, status: string, extra = "NULL"): Promise<number> {
  const r = await env.DB.prepare(`INSERT INTO proverbs (kind, paite, english, explainer, explainer_en, entered_from, status, contributor_name, reviewed_at) VALUES ('proverb', ?1, ?2, 'Paite note', 'English note', 'pai2en', ?3, 'Pa Test', ${extra}) RETURNING id`).bind(paite, english, status).first<{ id: number }>();
  return r!.id;
}

beforeEach(async () => {
  await env.DB.batch(["proverb_answers", "proverbs", "style_examples", "style_rules"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
  forgetStyleCache();
});

describe("proverb pages", () => {
  it("a live proverb has a page with h1 lang pck, Quotation JSON-LD, canonical and one set of share tags", async () => {
    const a = await proverb("Tui ki ngai", "Water is wanted", "live");
    const b = await proverb("Lam a hoih", "A good road", "live");
    const r = await call(`/proverbs/${a}`);
    expect(r.status).toBe(200);
    const t = await r.text();
    expect(t).toContain('<h1 lang="pck">Tui ki ngai</h1>');
    expect(t).toContain(`<link rel="canonical" href="https://paite.lamkalabs.com/proverbs/${a}">`);
    const bl = blocks(t);
    expect(bl.length).toBe(1);
    const j = JSON.parse(bl[0]);
    expect(j["@type"]).toBe("Quotation");
    expect(j.text).toBe("Tui ki ngai");
    expect(j.inLanguage).toBe("pck");
    expect(j.url).toBe(`https://paite.lamkalabs.com/proverbs/${a}`);
    expect(j.isPartOf.url).toBe("https://paite.lamkalabs.com/proverbs");
    expect(t).toContain("Added by Pa Test");
    expect(t).toContain(`href="/proverbs/${b}" rel="next"`);
    expect(t).toContain(`href="/proverbs#p-${a}"`);
    for (const tag of ['property="og:title"', 'property="og:description"', 'property="og:url"', 'property="og:type" content="article"', 'property="og:image" content="https://paite.lamkalabs.com/og.png?v=4"', 'name="twitter:card" content="summary_large_image"']) expect(count(t, tag)).toBe(1);
  });
  it("open, pending, hidden, one-sided and missing proverbs are 404 with no hint", async () => {
    const ids = [await proverb("A one", "A", "open"), await proverb("B two", "B", "pending"), await proverb("C three", "C", "hidden"), await proverb(null, "Only English", "live")];
    for (const id of [...ids, 999999]) {
      const r = await call(`/proverbs/${id}`);
      expect(r.status).toBe(404);
      expect(blocks(await r.text()).length).toBe(0);
    }
  });
  it("/proverbs links finished sayings to their own page", async () => {
    const a = await proverb("Tui ki ngai", "Water is wanted", "live");
    const o = await proverb("Open one", "Open", "open");
    const t = await text("/proverbs");
    expect(t).toContain(`<a href="/proverbs/${a}">Link</a>`);
    expect(t).not.toContain(`href="/proverbs/${o}"`);
  });
});

describe("sitemap index", () => {
  it("is an index, the children keep every old URL and add proverb pages; wiki only when public", async () => {
    const a = await proverb("Tui ki ngai", "Water is wanted", "live", "'2026-12-01 10:00:00'");
    const n = await proverb("No date", "No date", "live");
    await proverb("Open one", "Open", "open");
    await env.DB.prepare("INSERT INTO style_rules (slug, title, body, author, consent, status, created_by, created_at, updated_at) VALUES ('lou', 'Lou', 'b', 'A', 'given', 'approved', 'r@example.org', 1, 1767225600000)").run();
    const idx = await text("/sitemap.xml");
    expect(idx).toContain("<sitemapindex");
    expect(idx).not.toContain("<urlset");
    for (const c of ["pages", "proverbs", "dictionary"]) expect(idx).toContain(`<loc>https://paite.lamkalabs.com/sitemap-${c}.xml</loc>`);
    expect(idx).not.toContain("sitemap-wiki.xml");
    const on = { ...env, WIKI_PUBLIC: "1" };
    expect(await text("/sitemap.xml", on)).toContain("sitemap-wiki.xml");
    expect((await call("/sitemap-wiki.xml")).status).not.toBe(200);
    expect((await call("/sitemap-wiki.xml", on)).status).toBe(200);

    const pages = await text("/sitemap-pages.xml"), props = await text("/sitemap-proverbs.xml"), dict = await text("/sitemap-dictionary.xml");
    const all = pages + props + dict;
    const old = [...OLD_PAGES, "/laigelhdan/lou", ...dictionarySlugs().map((s) => `/dictionary/${encodeURIComponent(s)}`)];
    for (const u of old) expect(all, u).toContain(`<loc>https://paite.lamkalabs.com${u}</loc>`);
    expect(props).toContain(`<loc>https://paite.lamkalabs.com/proverbs/${a}</loc><lastmod>2026-12-01</lastmod>`);
    expect(props).toContain(`<loc>https://paite.lamkalabs.com/proverbs/${n}</loc></url>`);
    expect(count(props, "<url>")).toBe(2);
    // lastmod only where a real date is stored
    expect(pages).toContain("<loc>https://paite.lamkalabs.com/laigelhdan/lou</loc><lastmod>2026-01-01</lastmod>");
    expect(pages).toContain("<loc>https://paite.lamkalabs.com/</loc></url>");
    expect(dict).not.toContain("lastmod");
  });
});

describe("share tags", () => {
  it("a word page and a Laigelhdan rule carry each tag once", async () => {
    await env.DB.prepare("INSERT INTO style_rules (slug, title, body, summary_en, author, consent, status, created_by, created_at, updated_at) VALUES ('lou', 'Lou', 'b', 'Use Lou.', 'A', 'given', 'approved', 'r@example.org', 1, 1)").run();
    forgetStyleCache();
    for (const path of ["/dictionary/tui", "/laigelhdan/lou"]) {
      const t = await text(path);
      for (const tag of ['property="og:title"', 'property="og:description"', 'property="og:url"', 'property="og:type" content="article"', 'property="og:image"', 'name="twitter:card" content="summary_large_image"']) expect(count(t, tag), `${path} ${tag}`).toBe(1);
    }
  });
});
