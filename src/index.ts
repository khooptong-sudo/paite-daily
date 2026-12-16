import { renderAbout } from "./about";
import { zenodoLatest } from "./snapshot";
import { aiProviderName } from "./ai";
import { verifyReviewer } from "./login";
import { checkD1Reads } from "./d1watch";
import { checkMissedBackups, logged, runNightly } from "./export";
import { runOffsite } from "./offsite";
import { runPrereview } from "./prereview";
import { lockedRefill } from "./refill";
import { queueWanted } from "./wants";
import { syncSiteSources } from "./kbsite";
import { syncVectors } from "./kbvec";
import { handleContributor } from "./contributor";
import { esc, getContributors, renderPage } from "./contributors";
import { getGlossary, getWordExtras, renderGlossary } from "./glossary";
import { getSameOpposite, renderSameOpposite, sameOppositeJson } from "./sameopposite";
import { getProverbs, proverbsJson, renderProverbs } from "./proverbs";
import { LAMKA, ldScript } from "./jsonld";
import { getRules, renderRules, rulesJson } from "./rules";
import { keyboardFile } from "./keyboard";
import { wordOfDay } from "./wordofday";
import { getPlaces, renderPlaces } from "./places";
import { errorPage, handleEvent, recordError } from "./observability";
import { publicAudio } from "./recordings";
import { publicWordAudio } from "./wordrecordings";
import { publicOralAudio, renderOralPage } from "./oral";
import { getClips, renderListen } from "./listen";
import { dailyApi, renderDaily } from "./daily";
import { handleSay, renderSay, runSay } from "./say";
import { handleElder } from "./elder";
import { handleAttempts } from "./attempts";
import { handleNewWords } from "./newwords";
import { handleLaigelhdan, stylePaths } from "./laigelhdan";
// Shelved 8 Dec 2026 (owner): /interview (src/interview.ts, plans/049) is unpublished until the owner's new plan.
import { handleReaders, handleReadProgress, refreshLevels } from "./readers";
import { handleLearnAccount, learnToday, renderLearn } from "./learn";
import { handleGroups, renderGroups } from "./groups";
import { refreshAllBoards, renderGroupPage, renderWall } from "./groupboards";
import { handleEventsPage, nowLine, refreshRunning } from "./events";
import { handleCertificates } from "./certificates";
import { handleTeach } from "./teach";
import { handleState, latestPublishedYear, publishedYears } from "./stateofpaite";
import { isOwner } from "./access";
import { handleReview } from "./review";
import { handleAdmin, verifyAdmin } from "./admin";
import { handleIngest } from "./kbapi";
import { renderArticlePage, renderSourcePage, renderVersionPage, renderWikiHow, renderWikiIndex, resolvePwId } from "./kbarticle";
import { publicEntityPaths, renderEntityList, renderEntityPage } from "./kbentity";
import { parsePwId, pwId } from "./pwid";
import { verifyTurnstile } from "./turnstile";
import { handleWriter } from "./writer";
import { handleAuth } from "./accounts";
import { handleWhatsapp } from "./whatsapp";
import { handleWritingsPublic, publicAvatar, renderWritings } from "./writings";
import type { Deps, Env } from "./types";
import { serveImage } from "./images";
import { handleBooksPublic } from "./books";
import { handleSongsPublic, publishedSongPaths } from "./songs";
import { dictionaryAll, dictionaryApi } from "./dictionary";
import { dictionaryHome, dictionarySlugs, dictionaryWord } from "./dictionarypage";

const HOME_LD = {
  "@context": "https://schema.org", "@type": "WebSite", name: "Paite Daily", url: "https://paite.lamkalabs.com/", inLanguage: ["en", "pck"], publisher: LAMKA,
  potentialAction: { "@type": "SearchAction", target: "https://paite.lamkalabs.com/dictionary?q={search_term_string}", "query-input": "required name=search_term_string" },
};

/** /sitemap.xml: the main sections and every dictionary word page, for search engines. */
async function sitemap(env: Env, now: number): Promise<Response> {
  const base = "https://paite.lamkalabs.com";
  const pages = ["/", "/dictionary", "/books", "/writings", "/wiki", "/proverbs", "/same-opposite", "/glossary", "/listen", "/learn", "/say", "/try", "/new-words", "/laigelhdan", "/groups", "/groups/schools", "/groups/clans", "/events", "/teach", "/elder", "/la", "/contributors"];
  const wiki = env.WIKI_PUBLIC === "1" ? [...(await env.WIKI.prepare("SELECT slug FROM kb_articles WHERE status = 'published'").all<{ slug: string }>()).results.map((a) => `/wiki/${a.slug}`), ...(await publicEntityPaths(env))] : [];
  const oral = (await env.DB.prepare("SELECT id FROM oral_recordings WHERE status = 'accepted' AND consent_choice != 'archive' ORDER BY id").all<{ id: number }>()).results.map((r) => `/oral/${r.id}`);
  const urls = [...pages, ...(await publishedYears(env)).map((y) => `/state-of-paite/${y}`), ...(await publishedSongPaths(env)), ...(await stylePaths(env, now)), ...wiki, ...oral, ...dictionarySlugs().map((s) => `/dictionary/${encodeURIComponent(s)}`)];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `<url><loc>${base}${u.replace(/&/g, "&amp;")}</loc></url>`).join("\n")}\n</urlset>\n`;
  return new Response(xml, { headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "public, max-age=86400" } });
}

/** A word page is the same for every visitor (nothing reads a cookie), so a good one is kept at the edge for an hour; D1 bills reads. */
async function cachedWord(req: Request, env: Env, pathname: string, now: number, ctx?: ExecutionContext): Promise<Response> {
  const url = new URL(req.url);
  const cache = typeof caches !== "undefined" ? (caches as unknown as { default?: Cache }).default : undefined;
  const run = () => dictionaryWord(req, env, pathname.slice("/dictionary/".length), now, ctx);
  if (!cache || !ctx || url.search) return run(); // no ctx: a test or script call; nothing is kept
  const key = new Request(url.origin + url.pathname);
  const hit = await cache.match(key).catch(() => undefined);
  if (hit) { const r = new Response(hit.body, hit); r.headers.set("cache-control", "public, max-age=600"); r.headers.set("x-edge-cache", "hit"); return r; }
  const res = await run();
  if (res.status === 200) {
    const keep = new Response(res.clone().body, res);
    keep.headers.set("cache-control", "public, max-age=3600");
    const put = cache.put(key, keep).catch(() => {});
    ctx.waitUntil(put);
  }
  return res;
}

export function createApp(deps: Deps) {
  return async (req: Request, env: Env, ctx?: ExecutionContext): Promise<Response> => {
    const { pathname } = new URL(req.url);
    try {
      if (pathname === "/api/event" && req.method === "POST") return await handleEvent(req, env, deps.now());
      if (pathname === "/api/word-of-day" && req.method === "GET") return await wordOfDay(env, deps.now());
      if (pathname === "/api/daily" && req.method === "GET") return await dailyApi(env, deps.now());
      if (pathname === "/elder" || pathname.startsWith("/elder/") || pathname.startsWith("/api/elder/") || pathname.startsWith("/audio/elder/")) { const r = await handleElder(req, env, deps); if (r) return r; }
      if (pathname === "/try" || pathname.startsWith("/api/try")) { const r = await handleAttempts(req, env, deps); if (r) return r; }
      if (pathname === "/new-words" || pathname.startsWith("/api/new-words") || pathname.startsWith("/img/nw/")) { const r = await handleNewWords(req, env, deps); if (r) return r; }
      if (pathname === "/laigelhdan" || pathname === "/laigelhdan.json" || pathname.startsWith("/laigelhdan/")) { const r = await handleLaigelhdan(req, env, deps); if (r) return r; }
      if (pathname.startsWith("/api/say")) { const r = await handleSay(req, env, deps); if (r) return r; }
      if (pathname === "/say" && req.method === "GET") return new Response(renderSay(env.TURNSTILE_SITE_KEY), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=600" } });
      if ((pathname === "/read" || pathname.startsWith("/read/")) && req.method === "GET") { const page = await handleReaders(env, new URL(req.url), deps.now()); if (page) return page; }
      if (pathname === "/api/read/progress") return await handleReadProgress(req, env, deps.now());
      if (pathname === "/api/learn/today" && req.method === "GET") return await learnToday(req, env, deps.now());
      if (/^\/api\/learn\/(done|sync|me)$/.test(pathname)) return await handleLearnAccount(req, env, deps.now());
      if (pathname === "/api/groups" || pathname.startsWith("/api/groups/")) return await handleGroups(req, env, deps.now());
      if (pathname === "/api/dictionary/all" && req.method === "GET") return await dictionaryAll(env, deps.now());
      if (pathname === "/api/dictionary" && req.method === "GET") return await dictionaryApi(req, env, deps.now(), ctx);
      if ((pathname === "/dictionary" || pathname === "/dictionary/") && req.method === "GET") return await dictionaryHome(req, env, deps.now(), ctx);
      if (pathname.startsWith("/dictionary/") && req.method === "GET" && pathname.length < 400) return await cachedWord(req, env, pathname, deps.now(), ctx);
      if (pathname === "/sitemap.xml") return await sitemap(env, deps.now());
      if (pathname === "/glossary") { const xs = await getGlossary(env); return new Response(renderGlossary(xs, await getWordExtras(env, xs, deps.now()), Number(new URL(req.url).searchParams.get("w")) || 0), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } }); }
      if (pathname === "/proverbs") return new Response(renderProverbs(await getProverbs(env), env.TURNSTILE_SITE_KEY, Number(new URL(req.url).searchParams.get("s")) || 0), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
      if (pathname === "/proverbs.json") return new Response(proverbsJson(await getProverbs(env)), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=300" } });
      if (pathname === "/listen") return new Response(renderListen(await getClips(env)), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=600" } });
      if (pathname === "/daily") return new Response(renderDaily(), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=600" } });
      if (pathname === "/certificates" || pathname.startsWith("/certificates/") || pathname === "/verify" || pathname.startsWith("/verify/") || pathname.startsWith("/api/certificates/")) { const r = await handleCertificates(req, env, deps.now()); if (r) return r; }
      if (pathname === "/state-of-paite" || pathname.startsWith("/state-of-paite/")) { const r = await handleState(req, env, deps.now(), async (q) => { const e = await verifyAdmin(q, env, deps.now()); return !!e && isOwner(env, e); }); if (r) return r; }
      if (pathname === "/teach" || pathname.startsWith("/teach/")) { const r = await handleTeach(req, env, deps.now(), ctx); if (r) return r; }
      if (pathname === "/events" || pathname.startsWith("/events/")) { const r = await handleEventsPage(req, env, deps.now()); if (r) return r; }
      if (pathname === "/groups" && req.method === "GET") return await renderWall(env, await nowLine(env, deps.now()), new URL(req.url).searchParams.get("kind") ?? "");
      if (pathname.startsWith("/groups/") && req.method === "GET") { const r = await renderGroupPage(env, new URL(req.url), deps.now()); if (r) return r; }
      if (pathname === "/learn") return new Response(renderLearn(await nowLine(env, deps.now()), await latestPublishedYear(env)), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=600" } });
      if ((pathname === "/learn/group" || /^\/learn\/group\/\d{1,9}$/.test(pathname)) && req.method === "GET") return new Response(renderGroups(), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=600" } });
      if (pathname === "/same-opposite") return new Response(renderSameOpposite(await getSameOpposite(env), env.TURNSTILE_SITE_KEY), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
      if (pathname === "/same-opposite.json") return new Response(sameOppositeJson((await getSameOpposite(env)).pairs), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=300" } });
      if (pathname === "/contributors") return new Response(renderPage(await getContributors(env), undefined, env.TURNSTILE_SITE_KEY), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
      if (pathname === "/rules") return new Response(renderRules(await getRules(env, deps.now())), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
      if (pathname === "/rules.json") { const r = rulesJson(await getRules(env, deps.now())); r.headers.set("cache-control", "public, max-age=300"); return r; }
      if (pathname === "/words.tsv" || pathname === "/paite-wordlist.xml" || pathname === "/paite-gboard.zip") return (await keyboardFile(env, pathname, deps.now()))!;
      if (pathname === "/places") return new Response(renderPlaces(await getPlaces(env)), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
      if (pathname === "/about") return new Response(renderAbout(env.WIKI_PUBLIC === "1", await aiProviderName(env), await zenodoLatest(deps.fetch ?? fetch), await latestPublishedYear(env)), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=3600" } });
      if (pathname.startsWith("/audio/oral/") && req.method === "GET") return await publicOralAudio(req, env, pathname);
      if (pathname.startsWith("/oral/") && req.method === "GET" && /^\/oral\/\d{1,10}$/.test(pathname)) { const page = await renderOralPage(env, Number(pathname.slice(6))); if (page) return page; }
      if (pathname.startsWith("/audio/w/") && req.method === "GET") return await publicWordAudio(env, pathname);
      if (pathname.startsWith("/audio/") && req.method === "GET") return await publicAudio(env, pathname);
      if (pathname.startsWith("/wiki/api/ingest/")) return await handleIngest(req, env, deps.now());
      if (env.WIKI_PUBLIC === "1" && req.method === "GET" && /^\/wiki\/(v|id|source)\/[^/]+$/.test(pathname)) {
        const kind = pathname.split("/")[2];
        const arg = pathname.split("/")[3];
        const html = { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=3600" };
        const go = (to: string | null) => to ? new Response(null, { status: 301, headers: { location: to } }) : null;
        if (kind === "v" && /^\d{1,15}$/.test(arg)) {
          const page = await renderVersionPage(env, Number(arg), deps.now());
          if (typeof page === "string") return new Response(page, { headers: html });
          if (page) return go(page.to)!;
        } else if (kind === "id") {
          const id = parsePwId(arg);
          const r = id && go(await resolvePwId(env, id.kind, id.n));
          if (r) return r;
        } else if (kind === "source") {
          const id = parsePwId(arg);
          const page = id?.kind === "S" && pwId("S", id.n) === arg ? await renderSourcePage(env, id.n, new URL(req.url).searchParams.get("p")) : null;
          if (page !== null) return new Response(page, { headers: html });
        }
      }
      const ep = env.WIKI_PUBLIC === "1" && req.method === "GET" ? /^\/wiki\/(?:(place|clan|person)\/([a-z0-9-]{1,80})|(places|clans|people))$/.exec(pathname) : null;
      if (ep) {
        const page = ep[3] ? await renderEntityList(env, ep[3]) : await renderEntityPage(env, ep[1], ep[2], deps.now());
        if (page !== null) return new Response(page, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=300" } });
      }
      if (env.WIKI_PUBLIC === "1" && req.method === "GET" && (pathname === "/wiki" || /^\/wiki\/[a-z0-9-]{1,80}$/.test(pathname))) {
        const page = pathname === "/wiki" ? await renderWikiIndex(env) : pathname === "/wiki/how" ? renderWikiHow() : await renderArticlePage(env, pathname.slice(6));
        if (page !== null) return new Response(page, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=300" } });
      }
      if (req.method === "GET" && (pathname === "/writings" || pathname.startsWith("/writings/"))) {
        const page = await renderWritings(env, new URL(req.url), deps.now());
        if (page !== null) return new Response(page, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
      }
      if (pathname.startsWith("/avatars/") && req.method === "GET") return await publicAvatar(env, pathname);
      if (pathname.startsWith("/img/") && req.method === "GET") return await serveImage(req, env, deps, pathname, deps.now());
      if (pathname === "/la" || pathname.startsWith("/la/")) { const page = await handleSongsPublic(env, pathname, env.TURNSTILE_SITE_KEY); if (page) return page; }
      if (pathname === "/books" || pathname.startsWith("/books/")) { const page = await handleBooksPublic(req, env, deps, pathname); if (page) return page; }
      if (pathname.startsWith("/auth/whatsapp/")) return await handleWhatsapp(req, env, deps, ctx);
      if (pathname.startsWith("/auth/")) return await handleAuth(req, env, deps);
      if (pathname.startsWith("/write/api/")) return await handleWriter(req, env, deps, ctx);
      if (pathname.startsWith("/api/writings/")) return await handleWritingsPublic(req, env, deps, pathname);
      if (pathname === "/write" || pathname === "/write/" || pathname === "/write/index.html") {
        // The writer page is a static file; it needs the Turnstile site key like the front page.
        return new HTMLRewriter().on("html", { element: (el) => { el.setAttribute("data-sitekey", env.TURNSTILE_SITE_KEY); } }).transform(await env.ASSETS.fetch(req));
      }
      if (pathname.startsWith("/api/")) return await handleContributor(req, env, deps, ctx);
      if (pathname.startsWith("/review/api/")) return await handleReview(req, env, deps, ctx);
      if (pathname.startsWith("/admin/api/")) return await handleAdmin(req, env, deps, ctx);
      if (pathname === "/" || pathname === "/index.html") {
        const page = await env.ASSETS.fetch(req);
        const sid = new URL(req.url).searchParams.get("s");
        let ask: { title: string; desc: string; url: string } | null = null;
        if (sid && /^[0-9]{1,9}$/.test(sid)) {
          // Ask-a-relative link: the preview names the sentence. Any failure leaves the page as it is.
          const r = await env.DB.prepare("SELECT CASE WHEN direction = 'pai2en' THEN paite_prompt ELSE english END AS t FROM sentences WHERE id = ?1 AND status <> 'retired'").bind(Number(sid)).first<{ t: string | null }>().catch(() => null);
          if (r?.t) ask = { title: "Hiai Paite in bang chih ding? · How do you say this in Paite?", desc: `“${r.t}” · Answer it on Paite Daily.`, url: `https://paite.lamkalabs.com/?s=${Number(sid)}` };
        }
        const rw = new HTMLRewriter().on("html", { element: (el) => { el.setAttribute("data-sitekey", env.TURNSTILE_SITE_KEY); } }).on("head", { element: (el) => { el.append(ldScript(HOME_LD), { html: true }); } });
        const live = await nowLine(env, deps.now());
        if (live) rw.on("#event-now", { element: (el) => { el.removeAttribute("hidden"); el.setInnerContent(live, { html: true }); } });
        if (ask) {
          const a = ask, set = (sel: string, v: string) => rw.on(sel, { element: (el) => { el.setAttribute("content", esc(v)); } });
          set('meta[property="og:title"]', a.title); set('meta[name="twitter:title"]', a.title);
          set('meta[property="og:description"]', a.desc); set('meta[name="twitter:description"]', a.desc);
          set('meta[property="og:url"]', a.url);
        }
        return rw.transform(page);
      }
      return await env.ASSETS.fetch(req);
    } catch (err) {
      // Nothing may reach the visitor as a raw stack trace: log it, alert the owner, serve a plain page.
      const task = recordError(env, pathname, req.method, err);
      if (ctx) ctx.waitUntil(task); else await task;
      return errorPage(req, env);
    }
  };
}

const app = createApp({
  verifyTurnstile: (t, ip, env) => verifyTurnstile(t, ip, env),
  verifyReviewer: (req, env) => verifyReviewer(req, env, Date.now()),
  now: () => Date.now(),
});

/** Security headers on every response the worker makes (static files get the same from public/_headers). */
export const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "SAMEORIGIN",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Strict-Transport-Security": "max-age=31536000",
};
export function withSecurityHeaders(res: Response): Response {
  if (res.status === 101 || res.webSocket) return res;
  const out = new Response(res.body, res); // headers of fetched/redirect responses are immutable
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!out.headers.has(k)) out.headers.set(k, v);
  return out;
}

// Once a day, on the 05:00 UTC quarter-hour tick (10:30 IST), check that last night's backups
// left a result. Runs first in the tick so a slow job later in the chain cannot crowd it out.
function missedBackupCheck(env: Env, scheduledTime: number): Promise<void> {
  const t = new Date(scheduledTime);
  if (t.getUTCHours() !== 5 || t.getUTCMinutes() >= 15) return Promise.resolve();
  return logged(env, "backup_watch", () => checkMissedBackups(env, scheduledTime));
}

export default {
  fetch: async (req: Request, env: Env, ctx: ExecutionContext) => withSecurityHeaders(await app(req, env, ctx)),
  scheduled: async (c: ScheduledController, env: Env, ctx: ExecutionContext) => {
    ctx.waitUntil(
      c.cron === "*/15 * * * *" ? missedBackupCheck(env, c.scheduledTime).then(() => logged(env, "prereview", () => runPrereview(env, fetch))).then(() => logged(env, "refill", () => lockedRefill(env, fetch, Date.now()))).then(() => logged(env, "wants", () => queueWanted(env, fetch))).then(() => logged(env, "say", () => runSay(env, Date.now()))).then(() => logged(env, "wiki_site", () => syncSiteSources(env, Date.now()))).then(() => logged(env, "wiki_vectors", () => syncVectors(env, Date.now()))).then(() => logged(env, "group_boards", () => refreshAllBoards(env, Date.now()))).then(() => logged(env, "events", () => refreshRunning(env, Date.now())))
      : c.cron === "0 2 * * *" ? logged(env, "refill", () => lockedRefill(env, fetch, Date.now()))
      : c.cron === "30 3 * * *" ? logged(env, "offsite", () => runOffsite(env, Date.now()))
      : runNightly(env, fetch).then(() => logged(env, "readers", () => refreshLevels(env, Date.now()))).then(() => logged(env, "d1_reads", () => checkD1Reads(env, fetch))));
  },
} satisfies ExportedHandler<Env>;
