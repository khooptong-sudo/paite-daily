import { proverbSitemapRows } from "./proverbs";
import { dictionarySlugs } from "./dictionarypage";
import { publicEntityPaths } from "./kbentity";
import { publishedYears } from "./stateofpaite";
import type { Env } from "./types";

const BASE = "https://paite.lamkalabs.com";
const PAGES = ["/", "/dictionary", "/books", "/writings", "/wiki", "/proverbs", "/same-opposite", "/glossary", "/listen", "/learn", "/say", "/try", "/new-words", "/laigelhdan", "/groups", "/groups/schools", "/groups/clans", "/events", "/teach", "/elder", "/la", "/contributors"];

type U = [path: string, lastmod?: string];
/** A lastmod only from a real stored date: epoch milliseconds, or a SQLite "YYYY-MM-DD hh:mm:ss" text. */
const day = (v: number | string | null | undefined) => {
  if (typeof v === "number" && v > 0) return new Date(v).toISOString().slice(0, 10);
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : undefined;
};
const urlset = (us: U[]) => new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${us.map(([u, m]) => `<url><loc>${BASE}${u.replace(/&/g, "&amp;")}</loc>${m ? `<lastmod>${m}</lastmod>` : ""}</url>`).join("\n")}\n</urlset>\n`, { headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "public, max-age=86400" } });

/** The sitemap paths this worker answers: /sitemap.xml is an index of the others. */
export const SITEMAPS = ["/sitemap-pages.xml", "/sitemap-wiki.xml", "/sitemap-proverbs.xml", "/sitemap-dictionary.xml"];

export async function sitemap(env: Env, pathname: string): Promise<Response | null> {
  const wiki = env.WIKI_PUBLIC === "1";
  if (pathname === "/sitemap.xml") {
    const kids = SITEMAPS.filter((p) => wiki || p !== "/sitemap-wiki.xml");
    return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${kids.map((p) => `<sitemap><loc>${BASE}${p}</loc></sitemap>`).join("\n")}\n</sitemapindex>\n`, { headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "public, max-age=86400" } });
  }
  if (pathname === "/sitemap-pages.xml") {
    const rules = (await env.DB.prepare("SELECT slug, updated_at FROM style_rules WHERE status = 'approved' AND consent = 'given' ORDER BY ord, id").all<{ slug: string; updated_at: number }>()).results;
    const songs = (await env.DB.prepare("SELECT slug, published_at FROM songs WHERE status = 'published' ORDER BY id").all<{ slug: string; published_at: number | null }>()).results;
    const oral = (await env.DB.prepare("SELECT id, reviewed_at FROM oral_recordings WHERE status = 'accepted' AND consent_choice != 'archive' ORDER BY id").all<{ id: number; reviewed_at: number | null }>()).results;
    return urlset([
      ...PAGES.map((p): U => [p]),
      ...(await publishedYears(env)).map((y): U => [`/state-of-paite/${y}`]),
      ...songs.map((s): U => [`/la/${s.slug}`, day(s.published_at)]),
      ...rules.map((r): U => [`/laigelhdan/${r.slug}`, day(r.updated_at)]),
      ...oral.map((r): U => [`/oral/${r.id}`, day(r.reviewed_at)]),
    ]);
  }
  if (pathname === "/sitemap-wiki.xml" && wiki) {
    const arts = (await env.WIKI.prepare("SELECT slug, published_at FROM kb_articles WHERE status = 'published'").all<{ slug: string; published_at: number | null }>()).results;
    return urlset([...arts.map((a): U => [`/wiki/${a.slug}`, day(a.published_at)]), ...(await publicEntityPaths(env)).map((p): U => [p])]);
  }
  if (pathname === "/sitemap-proverbs.xml") return urlset((await proverbSitemapRows(env)).map((r): U => [`/proverbs/${r.id}`, day(r.reviewed_at)]));
  if (pathname === "/sitemap-dictionary.xml") return urlset(dictionarySlugs().map((s): U => [`/dictionary/${encodeURIComponent(s)}`]));
  return null;
}
