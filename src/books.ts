import { reviewerName } from "./access";
import { aiConfig } from "./ai";
import { CC_BY, recordConsent } from "./consent";
import { esc } from "./contributors";
import { dtop } from "./dtop";
import { FOOTER } from "./footer";
import { addChunks, addSource, chunkInsert, chunkText } from "./kb";
import { json, type Deps, type Env } from "./types";
import { slugify } from "./writings";

// Books (plans/books.md). A reviewer uploads a PDF the author shared; the browser reads it with pdf.js
// and sends the PDF in parts (R2 multipart) plus each page's text, or, for scanned pages, a picture of
// each page that the site's AI reads into text. The text becomes a pending wiki source (rights
// 'permission', not exportable); the book is readable on /books/<slug> once a second reviewer approves
// that source, and only if the author agreed (readable = 1).

const SITE = "https://paite.lamkalabs.com";
const PART = 20 * 1024 * 1024;
const MAX_PDF = 600 * 1024 * 1024;
type Book = {
  id: number; slug: string | null; title: string; author: string; year: string | null; language: string; kb_source_id: number | null;
  r2_key: string; upload_id: string | null; size: number; pages: number; page_w: number; page_h: number; spreads: number; scanned: number;
  readable: number; cover_key: string | null; status: string; added_by: string; created_at: number; updated_at: number;
  pictures: number; downloadable: number;
};
/** R2 key of the picture of one PDF page (made in the reviewer's browser, shown by the reader). */
const picKey = (id: number, n: number) => `books/${id}/p/${n}.webp`;
const isWebp = (b: Uint8Array) => b.length > 16 && new TextDecoder().decode(b.slice(0, 4)) === "RIFF" && new TextDecoder().decode(b.slice(8, 12)) === "WEBP";
const MAX_PIC = 3 * 1024 * 1024;
const fail = (error: string, status = 400) => json({ error }, status);
const str = (v: unknown, max: number) => (typeof v === "string" ? v.normalize("NFC").replace(/\s+/g, " ").trim().slice(0, max) : "");
const book = (env: Env, id: unknown) => (Number.isInteger(id) && (id as number) > 0 ? env.DB.prepare("SELECT * FROM books WHERE id = ?1").bind(id).first<Book>() : Promise.resolve(null));
async function sourceStatus(env: Env, id: number | null): Promise<string | null> {
  if (!id) return null;
  return (await env.WIKI.prepare("SELECT status FROM kb_sources WHERE id = ?1").bind(id).first<{ status: string }>())?.status ?? null;
}
/** Pages with text in the book's wiki source, plus pages recorded as blank. */
async function pagesDone(env: Env, sourceId: number | null, bookId?: number): Promise<number[]> {
  if (!sourceId) return [];
  const { results } = await env.WIKI.prepare("SELECT DISTINCT locator FROM kb_chunks WHERE source_id = ?1").bind(sourceId).all<{ locator: string | null }>();
  const done = new Set(results.map((r) => Number(/^page (\d+)$/.exec(r.locator ?? "")?.[1])).filter((n) => n > 0));
  if (bookId) for (const r of (await env.DB.prepare("SELECT page FROM book_blank_pages WHERE book_id = ?1").bind(bookId).all<{ page: number }>()).results) done.add(r.page);
  return [...done].sort((a, b) => a - b);
}
/** One page's text into the book's pending wiki source, split into wiki-sized passages. */
async function addPageText(env: Env, b: Book, page: number, text: string): Promise<Response | null> {
  if (!b.kb_source_id) return fail("no_source", 409);
  if ((await pagesDone(env, b.kb_source_id, b.id)).includes(page)) return null;
  const t = text.normalize("NFC").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
  if (!t || /^\[?(blank|no text)[^\]]*\]?\.?$/i.test(t)) {
    // A page with nothing to read is recorded, so it is not read again and the book can count as done.
    await env.DB.prepare("INSERT OR IGNORE INTO book_blank_pages (book_id, page) VALUES (?1, ?2)").bind(b.id, page).run();
    return null;
  }
  const chunks = chunkText(t, 1200).map((c) => ({ text: c, locator: `page ${page}` }));
  const r = await addChunks(env, b.kb_source_id, chunks);
  if (!("error" in r)) return null;
  if (r.error !== "not_pending") return fail(r.error, 409);
  // A book may be approved before every page is read (the owner's choice, 1 Dec 2026): the pages not
  // read yet still go in, after the ones there. Search vectors follow on their own (kbvec syncVectors).
  if ((await sourceStatus(env, b.kb_source_id)) !== "approved") return fail("source_decided", 409);
  const insert = chunkInsert(env);
  const rows = [];
  for (const c of chunks) {
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(c.text)))].map((x) => x.toString(16).padStart(2, "0")).join("");
    rows.push(insert.bind(b.kb_source_id, c.locator, c.text, hash));
  }
  if (rows.length) await env.WIKI.batch(rows);
  return null;
}

const OCR_PROMPT = `This is one page of a printed book in Paite (a Kuki-Chin language written in the Latin alphabet), sometimes with English.
Write out the text of the page exactly as printed, in reading order. Keep every word and its spelling, including Paite apostrophes and glottal marks (such as a\`n, pa'n).
Keep paragraphs apart with a blank line. Keep the line breaks of poems, songs and lists. Mark a heading with "# " at the start of its line.
Leave out running heads and page numbers at the very top or bottom. If a word cannot be read, write [?].
Reply with the page text only: no notes, no explanations.`;

/** The site's AI reads one page picture into text. Anthropic and OpenAI-style providers can see images. */
async function readPage(env: Env, fetcher: typeof fetch, jpegBase64: string): Promise<string> {
  const cfg = await aiConfig(env);
  if (!cfg) throw new Error("no_ai");
  if (cfg.kind === "anthropic") {
    const r = await fetcher(`${cfg.baseUrl.replace(/\/$/, "")}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": cfg.key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: cfg.model, max_tokens: 8000, messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: jpegBase64 } }, { type: "text", text: OCR_PROMPT }] }] }),
      signal: AbortSignal.timeout(110_000),
    });
    if (!r.ok) throw new Error(`ai_${r.status}`);
    const j = (await r.json()) as { content?: { type: string; text?: string }[] };
    return (j.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("").trim();
  }
  const r = await fetcher(`${cfg.baseUrl.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${cfg.key}` },
    body: JSON.stringify({ model: cfg.model, messages: [{ role: "user", content: [{ type: "text", text: OCR_PROMPT }, { type: "image_url", image_url: { url: `data:image/jpeg;base64,${jpegBase64}` } }] }] }),
    signal: AbortSignal.timeout(110_000),
  });
  if (!r.ok) throw new Error(`ai_${r.status}`);
  const j = (await r.json()) as { choices?: { message?: { content?: string } }[] };
  return (j.choices?.[0]?.message?.content ?? "").trim();
}

/** /review/api/books/*: a reviewer adds a book. Raw-body routes (PUT) come here before any JSON is read. */
export async function handleBooksReview(req: Request, env: Env, deps: Deps, email: string, sub: string): Promise<Response> {
  const now = deps.now(), url = new URL(req.url), q = url.searchParams;
  let b: Record<string, unknown> = {};
  if (req.method === "POST") { try { const j = await req.json(); if (j && typeof j === "object") b = j as Record<string, unknown>; } catch { return fail("bad_request"); } }

  if (sub === "/list" && req.method === "GET") {
    const { results } = await env.DB.prepare("SELECT id, slug, title, author, pages, spreads, scanned, readable, downloadable, pictures, status, kb_source_id, cover_key IS NOT NULL AS has_cover FROM books ORDER BY id DESC").all<Book>();
    const out = [];
    for (const r of results) out.push({ ...r, sourceStatus: await sourceStatus(env, r.kb_source_id), pagesDone: (await pagesDone(env, r.kb_source_id, r.id)).length });
    return json({ books: out });
  }
  if (sub === "/status" && req.method === "GET") {
    const r = await book(env, Number(q.get("id")));
    if (!r) return fail("not_found", 404);
    return json({ book: r, sourceStatus: await sourceStatus(env, r.kb_source_id), pagesDone: await pagesDone(env, r.kb_source_id, r.id) });
  }
  if (sub === "/start" && req.method === "POST") {
    const title = str(b.title, 200), author = str(b.author, 120), year = str(b.year, 20) || null;
    const language = ["pck", "en", "mixed"].includes(b.language as string) ? (b.language as string) : null;
    const pages = Number(b.pages), size = Number(b.size), w = Number(b.pageW), h = Number(b.pageH);
    if (!title || !author || !language || !Number.isInteger(pages) || pages < 1 || pages > 5000 || !(size > 0) || size > MAX_PDF || !(w > 0) || !(h > 0)) return fail("bad_request");
    // The open dataset (CC BY 4.0) may only hold this text if the author agreed to that licence; the
    // reviewer records it here, and kb_sources.exportable carries it to any later export.
    const cc = b.cc === true;
    const evidence = str(b.evidence, 500);
    if (!evidence) return fail("evidence_required");
    const note = (cc
      ? "Shared by the author to be read on Paite Daily and used by the Paite Wiki. The author agreed that its text may be shared in the open dataset under CC BY 4.0, with credit."
      : "Shared by the author to be read on Paite Daily and used by the Paite Wiki. All rights stay with the author; not for the open dataset.") + ` How the author agreed: ${evidence}`;
    const sourceId = await addSource(env, { kind: "book", title, author, publisher: null, year, url: null, language, rights: "permission", rightsNote: note, exportable: cc ? 1 : 0, trust: 2 } as never, email, now);
    await env.WIKI.prepare("UPDATE kb_sources SET exportable = ?2 WHERE id = ?1").bind(sourceId, cc ? 1 : 0).run();
    const readable = b.readable ? 1 : 0, download = b.readable && b.download === true ? 1 : 0;
    const [ins] = await env.DB.batch([env.DB.prepare(
      "INSERT INTO books (title, author, year, language, kb_source_id, r2_key, size, pages, page_w, page_h, spreads, scanned, readable, downloadable, status, added_by, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, '', ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?15, 'uploading', ?13, ?14, ?14) RETURNING id")
      .bind(title, author, year, language, sourceId, size, pages, w, h, b.spreads ? 1 : 0, b.scanned ? 1 : 0, readable, email, now, download),
      recordConsent(env, { kind: "book", who: "reviewer:" + email, whoName: author, licence: cc ? CC_BY : readable ? "permission:read-online" : "permission", terms: `A reviewer added this book with the author's permission. Read online: ${readable ? "yes" : "no"}. Download: ${download ? "yes" : "no"}. Open dataset under CC BY 4.0: ${cc ? "yes" : "no"}.`, method: "reviewer", evidence, recordedBy: email, at: now })]);
    const id = (ins.results[0] as { id: number }).id, key = `books/${id}.pdf`;
    const up = await env.WIKI_FILES.createMultipartUpload(key, { httpMetadata: { contentType: "application/pdf" } });
    await env.DB.prepare("UPDATE books SET r2_key = ?2, upload_id = ?3, slug = ?4 WHERE id = ?1").bind(id, key, up.uploadId, `${slugify(title, "book")}-${id}`).run();
    return json({ id, sourceId, partSize: PART });
  }
  if (sub === "/part" && req.method === "PUT") {
    const r = await book(env, Number(q.get("id"))), n = Number(q.get("n"));
    if (!r || r.status !== "uploading" || !r.upload_id) return fail("not_uploading", 409);
    if (!Number.isInteger(n) || n < 1 || n > 10000) return fail("bad_request");
    if (Number(req.headers.get("content-length") || 0) > PART + 1024) return fail("too_large", 413);
    const bytes = await req.arrayBuffer();
    if (bytes.byteLength > PART + 1024 || bytes.byteLength === 0) return fail("too_large", 413);
    if (n === 1 && new TextDecoder().decode(new Uint8Array(bytes, 0, 5)) !== "%PDF-") return fail("not_pdf");
    const part = await env.WIKI_FILES.resumeMultipartUpload(r.r2_key, r.upload_id).uploadPart(n, bytes);
    return json({ partNumber: part.partNumber, etag: part.etag });
  }
  if (sub === "/finish" && req.method === "POST") {
    const r = await book(env, b.id);
    if (!r || r.status !== "uploading" || !r.upload_id) return fail("not_uploading", 409);
    const parts = Array.isArray(b.parts) ? (b.parts as { partNumber: number; etag: string }[]).filter((p) => Number.isInteger(p.partNumber) && typeof p.etag === "string") : [];
    if (!parts.length) return fail("bad_request");
    const obj = await env.WIKI_FILES.resumeMultipartUpload(r.r2_key, r.upload_id).complete(parts.sort((a, c) => a.partNumber - c.partNumber));
    if (obj.size !== r.size) { await env.WIKI_FILES.delete(r.r2_key); return fail("size_mismatch", 409); }
    await env.DB.prepare("UPDATE books SET status = 'ready', upload_id = NULL, updated_at = ?2 WHERE id = ?1").bind(r.id, now).run();
    return json({ ok: true, slug: r.slug });
  }
  if (sub === "/cover" && req.method === "PUT") {
    const r = await book(env, Number(q.get("id")));
    if (!r) return fail("not_found", 404);
    const bytes = new Uint8Array(await req.arrayBuffer());
    if (!isWebp(bytes) || bytes.length > 1024 * 1024) return fail("bad_image");
    // A new name each time: the shelf links the cover by its name, so a remade cover shows at once.
    const key = `books/${r.id}-cover-${Date.now().toString(36)}.webp`;
    await env.WIKI_FILES.put(key, bytes, { httpMetadata: { contentType: "image/webp" } });
    await env.DB.prepare("UPDATE books SET cover_key = ?2 WHERE id = ?1").bind(r.id, key).run();
    if (r.cover_key && r.cover_key !== key) await env.WIKI_FILES.delete(r.cover_key);
    return json({ ok: true });
  }
  // The picture of one PDF page, for the reader. Sent again, it replaces the old one.
  if (sub === "/picture" && req.method === "PUT") {
    const r = await book(env, Number(q.get("id"))), n = Number(q.get("n"));
    if (!r || r.status !== "ready") return fail("not_found", 404);
    if (!Number.isInteger(n) || n < 1 || n > r.pages) return fail("bad_request");
    if (Number(req.headers.get("content-length") || 0) > MAX_PIC) return fail("too_large", 413);
    const bytes = new Uint8Array(await req.arrayBuffer());
    if (!isWebp(bytes) || bytes.length > MAX_PIC) return fail("bad_image");
    const had = await env.WIKI_FILES.head(picKey(r.id, n));
    await env.WIKI_FILES.put(picKey(r.id, n), bytes, { httpMetadata: { contentType: "image/webp" } });
    if (!had) await env.DB.prepare("UPDATE books SET pictures = MIN(pages, pictures + 1) WHERE id = ?1").bind(r.id).run();
    return json({ ok: true });
  }
  /** Which PDF pages already have a picture, so making them can pick up where it stopped. */
  if (sub === "/pictures" && req.method === "GET") {
    const r = await book(env, Number(q.get("id")));
    if (!r) return fail("not_found", 404);
    const have: number[] = [];
    let cursor: string | undefined;
    do {
      const l = await env.WIKI_FILES.list({ prefix: `books/${r.id}/p/`, cursor, limit: 1000 });
      for (const o of l.objects) { const n = Number(/\/(\d+)\.webp$/.exec(o.key)?.[1]); if (n > 0) have.push(n); }
      cursor = l.truncated ? l.cursor : undefined;
    } while (cursor);
    if (have.length !== r.pictures) await env.DB.prepare("UPDATE books SET pictures = ?2 WHERE id = ?1").bind(r.id, have.length).run();
    return json({ pages: r.pages, have: have.sort((a, c) => a - c) });
  }
  // Whether people may download the PDF (only with the author's permission).
  if (sub === "/download" && req.method === "POST") {
    const r = await book(env, b.id);
    if (!r) return fail("not_found", 404);
    await env.DB.prepare("UPDATE books SET downloadable = ?2, updated_at = ?3 WHERE id = ?1").bind(r.id, b.on === true ? 1 : 0, now).run();
    return json({ ok: true, downloadable: b.on === true });
  }
  if (sub === "/text" && req.method === "POST") {
    const r = await book(env, b.id), page = Number(b.page);
    if (!r) return fail("not_found", 404);
    if (!Number.isInteger(page) || page < 1 || page > r.pages || typeof b.text !== "string" || b.text.length > 60_000) return fail("bad_request");
    return (await addPageText(env, r, page, b.text)) ?? json({ ok: true });
  }
  if (sub === "/ocr" && req.method === "POST") {
    const r = await book(env, b.id), page = Number(b.page);
    if (!r) return fail("not_found", 404);
    if (!Number.isInteger(page) || page < 1 || page > r.pages || typeof b.image !== "string" || b.image.length > 6_000_000 || !/^[A-Za-z0-9+/=]+$/.test(b.image)) return fail("bad_request");
    if ((await pagesDone(env, r.kb_source_id, r.id)).includes(page)) return json({ ok: true, skipped: true });
    let text: string;
    try { text = await readPage(env, deps.fetch ?? fetch, b.image); }
    catch (e) { return fail((e as Error).message === "no_ai" ? "no_ai" : "ai_failed", 502); }
    const bad = await addPageText(env, r, page, text);
    return bad ?? json({ ok: true, text });
  }
  return fail("not_found", 404);
}

// ---- Public: the shelf and the reader ----
function shell(title: string, desc: string, canon: string, body: string, extraHead = ""): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)}</title>
<meta name="theme-color" content="#f5f1e8">
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${esc(canon)}">
<meta property="og:site_name" content="Paite Daily">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<link rel="icon" href="/favicon.ico" sizes="32x32">
<script>document.documentElement.className="js"</script>
<link rel="stylesheet" href="/style.css">
<script src="/theme.js"></script>
<link rel="stylesheet" href="/desktop.css" media="(min-width: 1024px)">
<link rel="stylesheet" href="/reader.css?v=224">
${extraHead}
</head>
<body class="cp blue books">
${dtop("books")}
${body}
${FOOTER}
</body></html>`;
}
async function visible(env: Env, b: Book): Promise<boolean> {
  return b.status === "ready" && b.readable === 1 && (await sourceStatus(env, b.kb_source_id)) === "approved";
}
async function isReviewer(req: Request, env: Env, deps: Deps): Promise<boolean> {
  const email = await deps.verifyReviewer(req, env).catch(() => null);
  return !!(email && (await reviewerName(env, email)));
}

/** GET /books, /books/<slug>, /books/<slug>/file, /books/<slug>/cover. */
export async function handleBooksPublic(req: Request, env: Env, deps: Deps, pathname: string): Promise<Response | null> {
  if (req.method !== "GET" && req.method !== "HEAD") return null;
  if (pathname === "/books" || pathname === "/books/") {
    const { results } = await env.DB.prepare("SELECT * FROM books WHERE status = 'ready' AND readable = 1 ORDER BY id DESC").all<Book>();
    const shelf: Book[] = [];
    for (const r of results) if (await visible(env, r)) shelf.push(r);
    const cards = shelf.map((r) => `<a class="bk" href="/books/${esc(r.slug!)}"><span class="bk-cover">${r.cover_key ? `<img src="/books/${esc(r.slug!)}/cover?v=${esc(r.cover_key.replace(/^.*-cover-?|\.webp$/g, "") || "1")}" alt="" loading="lazy" width="240" height="320">` : `<span class="bk-blank">${esc(r.title)}</span>`}</span><b>${esc(r.title)}</b><small>${esc(r.author)}${r.year ? ` · ${esc(r.year)}` : ""}</small></a>`).join("");
    return html(shell("Laibu · Books · Paite Daily", "Paite books to read online, shared by their authors.", `${SITE}/books`,
      `<header class="hero"><div class="hero-nav"><a class="back" href="/writings"><span aria-hidden="true">&larr;</span> Laikung Pa'n</a></div><h1>Laibu</h1><p>Paite books to read online, shared by their authors</p></header>
<main class="bk-shelf">${cards || '<p class="wempty">No books yet.</p>'}</main>
<p class="bk-offer"><a href="/books/submit">Wrote a book in Paite? Submit it to Laibu &rarr;</a></p>
<p class="bk-offer"><a href="/read">Learning Paite? Try the graded readers</a></p>`));
  }
  if (pathname === "/books/submit") {
    const en = (t: string) => `<span class="en">${t}</span>`;
    return html(shell("Submit a Book · Laibu · Paite Daily", "Share your Paite book on Laibu, for everyone to read online.", `${SITE}/books/submit`,
      `<header class="hero"><div class="hero-nav"><a class="back" href="/books"><span aria-hidden="true">&larr;</span> Laibu</a></div><h1>Submit a Book</h1><p>Paite pau a laibu kibawl, Paite te thu leh vai kigelh khakna pouh, Paite laigelhmite gelhte, hiai mun ah hong koih lut tei ve mi simtheih di'n.${en("Share your Paite book on Laibu, for everyone to read online.")}</p></header>
<main class="bk-submit">
<p>Paite Wiki in Paite pau a laibu kigelh peuhmah deih gige a, English a kigelh Paite te tangthu, Paite te thu ahihnak leh leng ki deih lua ahi. Huchi dan laibu gelhtu nahih leh, leh huchi bang laibute na neih leh - phalna telin, hiai mun a koihkhawm dingin hon pelut tei ve aw. Online a kepbitna ahih bakah asimnuam pouh in ut hunhun a asimtheih di un koihkhe leng chih kilunggulh gige ahi.${en("Laibu keeps Paite books so that anyone can read them online, free. If you wrote a book in Paite, or you hold the rights to one, we would be glad to add it.")}</p>
<h2>Khaktuakte${en("What to Send")}</h2>
<ol>
<li>Laibu PDF format (softcopy). Scan thoh leng poilou.${en("The book as a PDF file. A scan is fine if the pages are clear.")}</li>
<li>A laibu min, agelhtu min, leh a kisut kum.${en("The title, the author's name and the year it was published.")}</li>
<li>A kawm chiangtak a lang deihhuai se.${en("A picture of the cover, if the PDF does not start with one.")}</li>
<li>Anuai a na dawnnate.${en("Your answers to the three questions below.")}</li>
</ol>
<h2>Agelhtu kianga dotna thumte${en("Three Questions for the Author")}</h2>
<ol>
<li>Miteng simtheih dia koihkhiak na phal hia?${en("May anyone read the whole book online?")}</li>
<li>A utpeuh mah in a PDF download theih dia koih di'n na phal hia?${en("May people also download the PDF?")}</li>
<li>A laibu in a thutuunte AI train na dia zatdi'n na phal hia? Hiai hileh, a utpeuh mah in athawn in zang theih di ua, agelhtu min leh a laksawnnate min hon tuangsak ding hi.${en("May its text go into the open Paite dataset under CC BY 4.0? That means anyone may reuse it with credit, including to train AI that understands Paite.")}</li>
</ol>
<p>Nang ut leh utlouh himai ahi, nang thu. Dotna khatna vuak leng hithei.${en("Each one is your choice. A yes to the first is enough for the book to appear on Laibu.")}</p>
<h2>Khaklut ding dan${en("How to Send It")}</h2>
<p>WhatsApp ah: <a href="https://wa.me/918375098415">+91 83750 98415</a>, ahihkeileh email ah: <a href="mailto:khooptong@gmail.com">khooptong@gmail.com</a> toh <a href="mailto:theconcierge@lamkalabs.com">theconcierge@lamkalabs.com</a>.${en("Send it by WhatsApp to +91 83750 98415, or by email to khooptong@gmail.com or theconcierge@lamkalabs.com.")}</p>
<p>Endiktute'n a velchet zoh chiang ua Laibu koihna mun a kikoih lut ding ahi a, koihlut zoh chiangin hon ki theisak ding.${en("A reviewer checks every book before it goes on the shelf, and we will tell you when it is up.")}</p>
</main>`));
  }
  const m = /^\/books\/([a-z0-9-]{1,220})(\/file|\/cover|\/download|\/page\/(\d{1,4}))?$/.exec(pathname);
  if (!m) return null;
  const r = await env.DB.prepare("SELECT * FROM books WHERE slug = ?1").bind(m[1]).first<Book>();
  if (!r || r.status !== "ready") return null;
  const pub = await visible(env, r);
  if (!pub && !(await isReviewer(req, env, deps))) return null;

  if (m[2] === "/cover") {
    const obj = r.cover_key ? await env.WIKI_FILES.get(r.cover_key) : null;
    return obj ? new Response(obj.body, { headers: { "content-type": "image/webp", "cache-control": "public, max-age=86400", "x-content-type-options": "nosniff" } }) : null;
  }
  if (m[3]) return await pagePicture(req, env, r, Number(m[3]), pub);
  if (m[2] === "/file") return await pdfBytes(req, env, r, "inline");
  if (m[2] === "/download") return r.downloadable ? await pdfBytes(req, env, r, `attachment; filename="${r.slug}.pdf"`) : null;

  const data = { file: `/books/${r.slug}/file`, pic: r.pictures > 0 ? `/books/${r.slug}/page/` : null, pages: r.pages, spreads: r.spreads, w: r.page_w, h: r.page_h, slug: r.slug, title: r.title };
  const mb = Math.max(1, Math.round(r.size / 1048576));
  const dl = r.downloadable
    ? `<a class="rd-btn rd-dl" href="/books/${esc(r.slug!)}/download" download aria-label="Download the book (PDF, ${mb} MB)" title="Download (PDF, ${mb} MB)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg></a>`
    : "";
  const note = r.downloadable
    ? `Shared by the author for the Paite community, to read here or download (PDF, ${mb} MB).`
    : "Shared by the author for the Paite community, to read here. It cannot be downloaded.";
  // The first picture is asked for at once, before the reader's script runs (most readers start at the cover).
  const first = r.pictures > 0 ? `<link rel="preload" as="image" href="/books/${esc(r.slug!)}/page/1" fetchpriority="high">` : "";
  return html(shell(`${r.title} · ${r.author} · Paite Daily`, `${r.title} by ${r.author}, to read online on Paite Daily.`, `${SITE}/books/${r.slug}`,
    `<main class="rd" id="reader" data-book="${esc(JSON.stringify(data))}">
<header class="rd-head"><a class="rd-back" href="/books">&larr; Laibu</a><div class="rd-title"><h1>${esc(r.title)}</h1><p>${esc(r.author)}${r.year ? ` · ${esc(r.year)}` : ""}</p></div>${dl}<button type="button" class="rd-btn rd-full" aria-pressed="false" aria-label="Full page" title="Full page"><svg viewBox="0 0 24 24" aria-hidden="true"><path class="rd-in" d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/><path class="rd-out" d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg></button></header>
<div class="rd-stage" aria-live="polite"><div class="rd-book"><div class="rd-leaf rd-l"></div><div class="rd-leaf rd-r"></div></div><p class="rd-wait">Opening the book…</p></div>
<nav class="rd-bar" aria-label="Pages"><button type="button" class="rd-prev" aria-label="Previous page">&larr;</button><input type="range" class="rd-slider" min="1" max="1" value="1" aria-label="Page"><span class="rd-where"></span><button type="button" class="rd-next" aria-label="Next page">&rarr;</button></nav>
<p class="rd-note">${note}</p>
</main>
<script type="module" src="/reader.js?v=224"></script>`, first));
}
const html = (s: string) => new Response(s, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });

/** One page's picture. Kept at the edge (Cache API) for a book anyone may read, so it comes back at once. */
async function pagePicture(req: Request, env: Env, r: Book, n: number, pub: boolean): Promise<Response | null> {
  if (n < 1 || n > r.pages) return null;
  const edge = pub && typeof caches !== "undefined" ? (caches as unknown as { default: Cache }).default : null;
  const ck = new Request(new URL(`/books/${r.slug}/page/${n}`, req.url).toString());
  const hit = edge ? await edge.match(ck).catch(() => undefined) : undefined;
  if (hit) return hit;
  const obj = await env.WIKI_FILES.get(picKey(r.id, n));
  if (!obj) return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
  const res = new Response(obj.body, { headers: { "content-type": "image/webp", "cache-control": pub ? "public, max-age=86400" : "private, max-age=600", etag: obj.httpEtag, "x-content-type-options": "nosniff", "x-robots-tag": "noindex" } });
  if (edge) { await edge.put(ck, res.clone()).catch(() => {}); }
  return res;
}

/** The PDF: for the reader (inline, with byte ranges so pdf.js fetches only the pages it shows) or as a download. */
async function pdfBytes(req: Request, env: Env, r: Book, disposition: string): Promise<Response> {
  const head = { "content-type": "application/pdf", "accept-ranges": "bytes", "cache-control": "private, max-age=3600", "content-disposition": disposition, "x-content-type-options": "nosniff", "x-robots-tag": "noindex" };
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") ?? "");
  if (range && (range[1] || range[2])) {
    let start: number, end: number;
    if (range[1]) { start = Number(range[1]); end = range[2] ? Math.min(Number(range[2]), r.size - 1) : r.size - 1; }
    else { const n = Math.min(Number(range[2]), r.size); start = r.size - n; end = r.size - 1; }
    if (start > end || start >= r.size) return new Response(null, { status: 416, headers: { "content-range": `bytes */${r.size}` } });
    const obj = await env.WIKI_FILES.get(r.r2_key, { range: { offset: start, length: end - start + 1 } });
    if (!obj) return new Response(null, { status: 404 });
    return new Response(req.method === "HEAD" ? null : obj.body, { status: 206, headers: { ...head, "content-range": `bytes ${start}-${end}/${r.size}`, "content-length": String(end - start + 1) } });
  }
  if (req.method === "HEAD") return new Response(null, { headers: { ...head, "content-length": String(r.size) } });
  const obj = await env.WIKI_FILES.get(r.r2_key);
  if (!obj) return new Response(null, { status: 404 });
  return new Response(obj.body, { headers: { ...head, "content-length": String(r.size) } });
}
