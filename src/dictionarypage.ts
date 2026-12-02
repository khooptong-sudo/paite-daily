import { esc } from "./contributors";
import { didYouMean, fold, looksEnglish, lookupWord, recordMiss, searchAll, searchGlossary, searchSentences, slugOf, wordsMeaning, type Example, type Word } from "./dictionary";
import data from "./dictionary.json";
import { applyEdits, loadEdits, matchEdits, sensesText, type Edit } from "./dictionaryedits";
import { extrasFor, type Clip, type Extras } from "./dictionaryextras";
import { dtop } from "./dtop";
import { FOOTER } from "./footer";
import type { Env } from "./types";

// /dictionary (search, with ?q= for a shareable, no-script result) and /dictionary/<word> (one word's page:
// every meaning, the words that mean it, the community's word list, and verified sentences that use it).
// Search logic lives in src/dictionary.ts; the live search on these pages is public/dict.js.

const SITE = "https://paite.lamkalabs.com";
const TOTAL = (data.entries as unknown[]).length;

function shell(title: string, desc: string, canon: string, body: string, opts: { noindex?: boolean; sitekey?: string } = {}): string {
  return `<!doctype html>
<html lang="en"${opts.sitekey ? ` data-sitekey="${esc(opts.sitekey)}"` : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)}</title>
<meta name="theme-color" content="#f5f1e8">
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${esc(canon)}">
${opts.noindex ? '<meta name="robots" content="noindex">\n' : ""}<meta property="og:site_name" content="Paite Daily">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(canon)}">
<link rel="icon" href="/favicon.ico" sizes="32x32">
<script>document.documentElement.className="js"</script>
<link rel="preload" href="/fonts/youngserif-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/instrumentserif-italic-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/inter-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/fonts.css">
<link rel="stylesheet" href="/style.css">
<script src="/theme.js"></script>
<link rel="stylesheet" href="/desktop.css" media="(min-width: 1024px)">
<link rel="stylesheet" href="/dictionary.css?v=169">
</head>
<body class="cp blue dictpage">
${dtop("dictionary")}
${body}
<div id="turnstile"></div>
${FOOTER}
<script src="/dict.js?v=169" defer></script>
</body></html>`;
}
const page = (s: string, status = 200) => new Response(s, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": status === 200 ? "public, max-age=600" : "no-store" } });

function searchForm(q: string, autofocus: boolean, home = false): string {
  return `<form class="dict" id="dict" role="search" action="/dictionary" method="get" autocomplete="off"${home ? ' data-page="1"' : ""}>
  <label class="dict-box"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg><input type="search" id="dict-q" name="q" value="${esc(q)}" maxlength="80" enterkeyhint="search" spellcheck="false"${autofocus ? " autofocus" : ""} placeholder="Search a word or phrase, Paite or English" aria-label="Search the dictionary, in Paite or English"></label>
  <p class="dict-status" id="dict-status" role="status" aria-live="polite"></p>
  <ul class="dict-list" id="dict-list"></ul>
</form>`;
}

/** The form for sending in a word the dictionary does not have; it waits for a reviewer (POST /api/word). */
function addForm(q: string, show: boolean, english: boolean, offer = false): string {
  return `<form class="dict-add card"${offer ? " data-offer" : ""} ${show ? "" : "hidden"} novalidate>
  <h2>Not here yet? Add it</h2>
  <p class="dict-add-lead">Nothing found for “<span class="dict-add-q">${esc(q)}</span>”. If you know the word, write it in Paite and English; a reviewer checks it, then it joins the word list.</p>
  <div class="dict-add-row">
    <label>Paite<input name="paite" maxlength="60" value="${english ? "" : esc(q)}" autocomplete="off" lang="pck"></label>
    <label>English<input name="english" maxlength="120" value="${english ? esc(q) : ""}" autocomplete="off" lang="en"></label>
  </div>
  <label>Note <small>(optional: how it is used, a region, an example)</small><input name="note" maxlength="200" autocomplete="off"></label>
  <button type="submit" class="primary">Send the word</button>
  <p class="dict-add-status" role="status"></p>
</form>`;
}

function wordItem(w: Word): string {
  const senses = w.senses.slice(0, 4);
  const body = senses.length === 1
    ? `<p class="dict-en">${esc(senses[0].text)}${senses[0].type ? `<span class="dict-type">${esc(senses[0].type)}</span>` : ""}</p>`
    : `<ol class="dict-senses">${senses.map((s) => `<li>${esc(s.text)}${s.type ? `<span class="dict-type">${esc(s.type)}</span>` : ""}</li>`).join("")}</ol>${w.senses.length > 4 ? `<p class="dict-more">${w.senses.length - 4} more meanings</p>` : ""}`;
  return `<li class="dict-item"><a class="dict-word" href="/dictionary/${encodeURIComponent(w.slug)}"><p class="dict-paite">${esc(w.head)}<span class="dict-lang">${w.lang === "pck" ? "Paite" : "English"}</span>${w.from === "glossary" ? '<span class="dict-tag">community</span>' : ""}</p>${body}${w.note ? `<p class="dict-note">${esc(w.note)}</p>` : ""}</a></li>`;
}
const exItems = (xs: Example[]) => xs.map((s) => `<li class="dict-item dict-ex"><p class="dict-paite">${esc(s.paite)}</p><p class="dict-en">${esc(s.english)}</p></li>`).join("");

/** GET /dictionary and /dictionary?q=… */
export async function dictionaryHome(req: Request, env: Env, now: number, ctx?: ExecutionContext): Promise<Response> {
  const q = (new URL(req.url).searchParams.get("q") ?? "").trim().slice(0, 80);
  let results = "", status = "", missing = false;
  if (fold(q)) {
    const { words, sentences } = await searchAll(env, q);
    missing = !words.length;
    if (missing) { const p = recordMiss(env, q, now).catch(() => {}); if (ctx) ctx.waitUntil(p); else await p; }
    status = !words.length && !sentences.length ? `Nothing found for “${esc(q)}”.` : [words.length && `${words.length} word${words.length === 1 ? "" : "s"}`, sentences.length && `${sentences.length} sentence${sentences.length === 1 ? "" : "s"}`].filter(Boolean).join(" · ");
    const phrase = /\s/.test(q);
    const ex = sentences.length ? `<li class="dict-group">In community sentences</li>${exItems(sentences)}` : "";
    results = `${phrase ? ex : ""}${words.length && sentences.length ? '<li class="dict-group">In the dictionary</li>' : ""}${words.map(wordItem).join("")}${phrase ? "" : ex}`;
    if (missing) {
      const s = didYouMean(q);
      if (s.length) results = `<li class="dict-suggest">Did you mean ${s.map((x) => `<a href="/dictionary/${encodeURIComponent(x.slug)}">${esc(x.head)}</a>`).join(", ")}?</li>${results}`;
    }
  }
  const form = searchForm(q, !q, true).replace('<p class="dict-status" id="dict-status" role="status" aria-live="polite"></p>', `<p class="dict-status" id="dict-status" role="status" aria-live="polite">${status}</p>`).replace('<ul class="dict-list" id="dict-list"></ul>', `<ul class="dict-list" id="dict-list">${results}</ul>`);
  const title = q ? `${q} · Paite–English Dictionary · Paite Daily` : "Paite–English Dictionary · Paite Daily";
  return page(shell(title, `Look up a word or phrase in Paite or English: ${TOTAL.toLocaleString("en")} dictionary entries, the community word list, and verified Paite sentences.`, `${SITE}/dictionary`,
    `<header class="hero dict-hero"><h1>Paite–English Dictionary</h1><p>Look up a word or phrase in Paite or English. ${TOTAL.toLocaleString("en")} entries, the community word list, and verified sentences from Paite speakers.</p></header>
<main class="dict-main">
<section class="card dict-card">${form}</section>
${addForm(q, missing, looksEnglish(q), true)}
<p class="dict-credit">Dictionary entries: the “Paite English Dictionary” app, used with its author’s permission. Community words and sentences: Paite Daily contributors, checked by a second speaker.</p>
</main>`, { noindex: !!q, sitekey: env.TURNSTILE_SITE_KEY }));
}

/** GET /dictionary/<word> */
export async function dictionaryWord(req: Request, env: Env, rawSlug: string, now: number, ctx?: ExecutionContext): Promise<Response> {
  let slug: string;
  try { slug = slugOf(decodeURIComponent(rawSlug)); } catch { return page("", 400); }
  if (!slug) return Response.redirect(`${SITE}/dictionary`, 302);
  // One address per word: /dictionary/Tui and /dictionary/tu'i both go to /dictionary/tui.
  if (encodeURIComponent(slug) !== rawSlug) return Response.redirect(`${new URL(req.url).origin}/dictionary/${encodeURIComponent(slug)}`, 301);
  const q = slug.replace(/-/g, " ");
  const edits = await loadEdits(env).catch(() => new Map<string, Edit>());
  const words = [...applyEdits(lookupWord(slug), edits), ...matchEdits(edits, q, new Set(lookupWord(slug).map((w) => w.key!))).filter((w) => w.rank === 0)];
  const community = (await searchGlossary(env, q, true).catch(() => [])).filter((g) => g.rank === 0);
  const meaning = applyEdits(wordsMeaning(slug), edits).filter((w) => !words.some((x) => x.head === w.head && x.lang === w.lang));
  const sentences = await searchSentences(env, q, 8).catch(() => []);
  const extra = await extrasFor(env, q);
  const shown = words[0]?.head ?? community[0]?.head ?? meaning[0]?.senses[0]?.text ?? q;

  const hasExtra = extra.clips.length + extra.links.length + extra.proverbs.length + extra.wiki.length > 0;
  if (!words.length && !community.length && !meaning.length && !sentences.length && !hasExtra) {
    const p = recordMiss(env, q, now).catch(() => {}); if (ctx) ctx.waitUntil(p); else await p;
    return page(shell(`${q} · Paite–English Dictionary`, `“${q}” is not in the Paite–English dictionary yet.`, `${SITE}/dictionary`,
      `<main class="dict-main"><nav class="dict-crumb"><a href="/dictionary">&larr; Dictionary</a></nav><header class="dict-head"><h1>${esc(q)}</h1><p>Not in the dictionary yet.</p></header>
<section class="card dict-card">${searchForm("", false)}</section>${addForm(q, true, looksEnglish(q))}</main>`, { noindex: true, sitekey: env.TURNSTILE_SITE_KEY }), 404);
  }

  const lang = (w: Word) => (w.lang === "pck" ? "Paite" : "English");
  const entry = (w: Word) => `<article class="card dict-entry"><p class="dict-entry-lang">${lang(w)} → ${w.lang === "pck" ? "English" : "Paite"}</p><h2 lang="${w.lang === "pck" ? "pck" : "en"}">${esc(w.head)}</h2>
<ol class="dict-entry-senses">${w.senses.map((s) => `<li><span>${esc(s.text)}</span>${s.type ? ` <em>${esc(s.type)}</em>` : ""}</li>`).join("")}</ol>${w.key ? fixForm(w) : ""}</article>`;
  const sections: string[] = [];
  if (extra.clips.length) sections.push(hearIt(extra.clips, q));
  if (community.length) sections.push(`<section class="card dict-sec"><h2>In the Community Word List</h2><ul class="dict-list">${community.map((w) => `<li class="dict-item"><p class="dict-paite">${esc(w.head)}</p><p class="dict-en">${esc(w.senses[0].text)}</p>${w.note ? `<p class="dict-note">${esc(w.note)}</p>` : ""}</li>`).join("")}</ul></section>`);
  if (meaning.length) sections.push(`<section class="card dict-sec"><h2>Words That Mean “${esc(q)}”</h2><ul class="dict-list">${meaning.map(wordItem).join("")}</ul></section>`);
  if (sentences.length) sections.push(`<section class="card dict-sec"><h2>In Community Sentences</h2><ul class="dict-list">${exItems(sentences)}</ul></section>`);
  const rel = related(extra);
  if (rel) sections.push(rel);

  const first = words[0] ?? community[0] ?? meaning[0];
  const desc = first ? `${shown}: ${first.senses.map((s) => s.text).slice(0, 3).join("; ")}. Paite–English dictionary on Paite Daily.` : `${shown} in Paite and English.`;
  const english = words.length ? words[0].lang === "en" : looksEnglish(q);
  return page(shell(`${shown} · Paite–English Dictionary · Paite Daily`, desc.slice(0, 300), `${SITE}/dictionary/${encodeURIComponent(slug)}`,
    `<main class="dict-main">
<nav class="dict-crumb"><a href="/dictionary">&larr; Dictionary</a></nav>
${words.map(entry).join("\n")}
${sections.join("\n")}
<section class="card dict-card"><h2 class="dict-again">Look up another word</h2>${searchForm("", false)}</section>
<details class="card dict-fix"><summary>Know another meaning, or a better spelling?</summary>${addForm(english ? "" : shown, true, english).replace(/<form class="dict-add card"[^>]*>\s*<h2>[^<]*<\/h2>\s*<p class="dict-add-lead">[\s\S]*?<\/p>/, '<form class="dict-add" novalidate><p class="dict-add-lead">Send it in. A reviewer checks it, then it joins the word list.</p>')}</details>
<p class="dict-credit">Dictionary entries: the “Paite English Dictionary” app, used with its author’s permission. Community words and sentences: Paite Daily contributors, checked by a second speaker.</p>
</main>`, { sitekey: env.TURNSTILE_SITE_KEY }));
}

/** "Suggest a correction" under an entry: the meanings as they are, one per line, to rewrite (POST /api/dictionary/fix). */
function fixForm(w: Word): string {
  return `<details class="dict-fixit"><summary>Suggest a correction</summary>
<form class="dict-fixform" data-entry="${esc(w.key!)}" novalidate>
<label>The meanings, one per line<textarea name="suggestion" rows="${Math.min(10, w.senses.length + 2)}" maxlength="2000">${esc(sensesText(w.senses))}</textarea></label>
<label>What is wrong? <small>(optional)</small><input name="note" maxlength="300" autocomplete="off" placeholder="e.g. two words are run together; the spelling is old"></label>
<button type="submit" class="primary">Send the correction</button>
<p class="dict-add-status" role="status"></p>
</form></details>`;
}

/** The word inside a sentence, marked (a single word only; a phrase is left as it is). */
function marked(text: string, q: string): string {
  if (q.includes(" ")) return esc(text);
  return text.split(/(\s+)/).map((t) => (fold(t) === q ? `<mark>${esc(t)}</mark>` : esc(t))).join("");
}
const PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="i-play" d="M8 5.5v13l11-6.5z"/><path class="i-stop" d="M7 7h10v10H7z"/></svg>';

/** Hear It Said: recordings of verified sentences that use the word, each with a play button (public/dict.js). */
function hearIt(clips: Clip[], q: string): string {
  return `<section class="card dict-sec dict-hear"><h2>Hear It Said</h2><ul class="dict-list">${clips.map((c) =>
    `<li class="dict-item dict-clip"><button type="button" class="dict-play" data-audio="${c.id}" aria-label="Play: ${esc(c.paite)}">${PLAY}</button><div><p class="dict-paite">${marked(c.paite, q)}</p><p class="dict-en">${esc(c.english)}</p>${c.readBy ? `<p class="dict-note">Read by ${esc(c.readBy)}</p>` : ""}</div></li>`).join("")}</ul>
<p class="dict-morelink"><a href="/listen">More Paite read aloud &rarr;</a></p></section>`;
}

/** Related: same and opposite words, proverbs and idioms, Paite Wiki articles. */
function related(x: Extras): string {
  const word = (w: string) => `<a href="/dictionary/${encodeURIComponent(slugOf(w))}">${esc(w)}</a>`;
  const same = x.links.filter((l) => l.kind === "same").map((l) => word(l.word));
  const opp = x.links.filter((l) => l.kind === "opposite").map((l) => word(l.word));
  const parts: string[] = [];
  if (same.length) parts.push(`<div class="dict-rel"><h3>Same meaning</h3><p>${same.join('<span aria-hidden="true"> · </span>')}</p></div>`);
  if (opp.length) parts.push(`<div class="dict-rel"><h3>Opposite</h3><p>${opp.join('<span aria-hidden="true"> · </span>')}</p></div>`);
  if (x.proverbs.length) parts.push(`<div class="dict-rel"><h3>Proverbs &amp; Idioms</h3><ul>${x.proverbs.map((p) => `<li><a href="/proverbs?s=${p.id}#p-${p.id}">${esc(p.paite)}</a><small>${esc(p.english)}</small></li>`).join("")}</ul></div>`);
  if (x.wiki.length) parts.push(`<div class="dict-rel"><h3>Paite Wiki</h3><ul>${x.wiki.map((a) => `<li><a href="/wiki/${esc(a.slug)}">${esc(a.title)}</a></li>`).join("")}</ul></div>`);
  return parts.length ? `<section class="card dict-sec dict-related"><h2>Related</h2>${parts.join("")}</section>` : "";
}

/** Every word page, for /sitemap.xml. */
export function dictionarySlugs(): string[] {
  const seen = new Set<string>();
  for (const [paite, english, , h] of data.entries as [string, string, string, string][]) { const s = slugOf(h === "p" ? paite : english); if (s && s.length <= 60) seen.add(s); }
  return [...seen];
}
