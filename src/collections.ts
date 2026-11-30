import type { Env } from "./types";

/**
 * The owner's other collections in the open dataset, next to the sentence pairs (src/export.ts):
 *   wiki/   approved Paite Wiki sources and their passages
 *   books/  books shared by their authors (their text lives in the book's own wiki source)
 * Only sources with kb_sources.exportable = 1 (the rights holder agreed to the open dataset) and status
 * 'approved' ever leave. The original PDFs must never be downloadable, so no R2 key, PDF link or cover
 * key is written: only the text, the credit and a link to the reading page.
 * Each run rebuilds every file from the database, so a withdrawn source drops out on the next run;
 * a file is committed only when its bytes changed.
 */

export const SITE = "https://paite.lamkalabs.com";
export const LICENCE = "CC-BY-4.0";

export type SourceRow = {
  id: number; kind: string; title: string; author: string | null; publisher: string | null; year: string | null;
  url: string | null; language: string; rights: string; rights_note: string | null;
};
export type ChunkRow = { source_id: number; ordinal: number; locator: string | null; text: string };
export type BookRow = {
  id: number; slug: string | null; title: string; author: string; year: string | null; language: string;
  kb_source_id: number | null; pages: number; scanned: number; readable: number; status: string;
};
export type CollectionsData = { sources: SourceRow[]; chunks: ChunkRow[]; books: BookRow[] };
export type CollectionFile = { path: string; content: string; items: number };

const inList = (n: number) => Array.from({ length: n }, (_, j) => `?${j + 1}`).join(",");

/** Everything the files are built from. Two databases: books in DB, sources and passages in WIKI. */
export async function loadCollections(env: Env): Promise<CollectionsData> {
  const { results: books } = await env.DB.prepare(
    "SELECT id, slug, title, author, year, language, kb_source_id, pages, scanned, readable, status FROM books ORDER BY id",
  ).all<BookRow>();
  const { results: sources } = await env.WIKI.prepare(
    `SELECT id, kind, title, author, publisher, year, url, language, rights, rights_note FROM kb_sources
     WHERE status = 'approved' AND exportable = 1 AND kind <> 'site' ORDER BY id`,
  ).all<SourceRow>();
  const chunks: ChunkRow[] = [];
  const ids = sources.map((s) => s.id);
  for (let i = 0; i < ids.length; i += 50) {
    const part = ids.slice(i, i + 50);
    const { results } = await env.WIKI.prepare(
      `SELECT source_id, ordinal, locator, text FROM kb_chunks WHERE source_id IN (${inList(part.length)}) ORDER BY source_id, ordinal`,
    ).bind(...part).all<ChunkRow>();
    chunks.push(...results);
  }
  return { sources, chunks, books };
}

const absUrl = (u: string | null) => (!u ? null : u.startsWith("/") ? SITE + u : /^https?:\/\//.test(u) ? u : null);

export function creditLine(title: string, author: string | null, year: string | null): string {
  return `"${title}"${author ? ` by ${author}` : ""}${year ? ` (${year})` : ""}, Paite Open Language Data via Paite Daily (paite.lamkalabs.com), CC BY 4.0`;
}

const jsonl = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : "");

/** Builds the files. Pure, so the dry-run script and the tests see exactly what the export writes. */
export function renderCollections(data: CollectionsData): CollectionFile[] {
  const byId = new Map(data.sources.map((s) => [s.id, s]));
  const chunksOf = new Map<number, ChunkRow[]>();
  for (const c of data.chunks) chunksOf.set(c.source_id, [...(chunksOf.get(c.source_id) ?? []), c]);
  // Any source that belongs to a book (ready or not) stays out of wiki/; ready books with an approved,
  // exportable source go to books/.
  const bookSourceIds = new Set(data.books.map((b) => b.kb_source_id).filter((x): x is number => x != null));
  const books = data.books.filter((b) => b.status === "ready" && b.kb_source_id != null && byId.has(b.kb_source_id));
  const wikiSources = data.sources.filter((s) => !bookSourceIds.has(s.id));

  const wikiMeta = wikiSources.map((s) => ({
    id: `wiki:${s.id}`,
    kind: s.kind,
    title: s.title,
    author: s.author,
    publisher: s.publisher,
    year: s.year,
    language: s.language,
    url: absUrl(s.url),
    rights: s.rights,
    rights_note: s.rights_note,
    licence: LICENCE,
    credit: creditLine(s.title, s.author, s.year),
    passages: (chunksOf.get(s.id) ?? []).length,
  }));
  const wikiPassages = wikiSources.flatMap((s) => (chunksOf.get(s.id) ?? []).map((c) => ({
    id: `wiki:${s.id}:${c.ordinal}`,
    source: `wiki:${s.id}`,
    ordinal: c.ordinal,
    locator: c.locator,
    language: s.language,
    text: c.text,
    licence: LICENCE,
    credit: creditLine(s.title, s.author, s.year),
  })));

  const bookMeta = books.map((b) => {
    const s = byId.get(b.kb_source_id!)!;
    return {
      id: `book:${b.id}`,
      title: b.title,
      author: b.author,
      year: b.year,
      language: b.language,
      pages: b.pages,
      // scanned: the text was read off page pictures by the AI, so expect reading mistakes
      text_from: b.scanned ? "ai-read-scan" : "pdf-text",
      // the reading page on the site, only when the author let anyone read it; never the PDF itself
      url: b.readable && b.slug ? `${SITE}/books/${b.slug}` : null,
      rights_note: s.rights_note,
      licence: LICENCE,
      credit: creditLine(b.title, b.author, b.year),
      passages: (chunksOf.get(s.id) ?? []).length,
    };
  });
  const bookPassages = books.flatMap((b) => (chunksOf.get(b.kb_source_id!) ?? []).map((c) => ({
    id: `book:${b.id}:${c.ordinal}`,
    book: `book:${b.id}`,
    ordinal: c.ordinal,
    locator: c.locator,
    language: b.language,
    text: c.text,
    licence: LICENCE,
    credit: creditLine(b.title, b.author, b.year),
  })));

  return [
    { path: "wiki/sources.jsonl", content: jsonl(wikiMeta), items: wikiMeta.length },
    { path: "wiki/passages.jsonl", content: jsonl(wikiPassages), items: wikiPassages.length },
    { path: "wiki/README.md", content: wikiReadme(wikiMeta), items: wikiMeta.length },
    { path: "books/books.jsonl", content: jsonl(bookMeta), items: bookMeta.length },
    { path: "books/passages.jsonl", content: jsonl(bookPassages), items: bookPassages.length },
    { path: "books/README.md", content: booksReadme(bookMeta), items: bookMeta.length },
  ];
}

const mdCell = (s: string | null | number) => String(s ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();

function wikiReadme(rows: { id: string; title: string; author: string | null; year: string | null; kind: string; language: string; passages: number; credit: string }[]): string {
  const total = rows.reduce((n, r) => n + r.passages, 0);
  return `# Paite Wiki sources

Texts the [Paite Wiki](${SITE}/wiki) is built on, with every passage the wiki can quote. ${rows.length} sources, ${total} passages.

- **Source:** Paite Daily (${SITE}), the Paite Wiki's approved sources.
- **Licence:** CC BY 4.0 (\`${LICENCE}\`). Each line also carries its own \`licence\` and \`credit\`.
- **Credit:** use the \`credit\` field of the line you use, for example: ${rows[0]?.credit ?? `"<title>" by <author> (<year>), Paite Open Language Data via Paite Daily (paite.lamkalabs.com), CC BY 4.0`}

## How it was gathered

Someone added each source on Paite Daily, and a second reviewer approved it before the wiki could use it. Only sources whose rights holder agreed that the text may be shared openly are here (\`exportable = 1\`). Pieces written on Paite Daily's Laikung Pa'n page are shared by their writers under CC BY 4.0. The text was cut into passages of up to about 4,000 characters; \`locator\` says where a passage sits in its source (a page or a heading). The site's own reviewed sentence pairs are not repeated here: they are in \`community/\`. Wiki articles written by AI are not included.

This folder is rebuilt from the site every night. A source that is withdrawn disappears on the next run.

## Files

- \`sources.jsonl\`: one line per source. Fields: \`id\`, \`kind\`, \`title\`, \`author\`, \`publisher\`, \`year\`, \`language\` (\`pck\` Paite, \`en\` English, \`mixed\`), \`url\`, \`rights\`, \`rights_note\`, \`licence\`, \`credit\`, \`passages\`.
- \`passages.jsonl\`: one line per passage. Fields: \`id\` (\`wiki:<source>:<ordinal>\`), \`source\`, \`ordinal\`, \`locator\`, \`language\`, \`text\`, \`licence\`, \`credit\`.

## Sources

| id | Title | Author | Year | Kind | Language | Passages |
|---|---|---|---|---|---|---|
${rows.map((r) => `| ${r.id} | ${mdCell(r.title)} | ${mdCell(r.author)} | ${mdCell(r.year)} | ${r.kind} | ${r.language} | ${r.passages} |`).join("\n")}
`;
}

function booksReadme(rows: { id: string; title: string; author: string; year: string | null; language: string; pages: number; passages: number; credit: string }[]): string {
  const total = rows.reduce((n, r) => n + r.passages, 0);
  return `# Paite books

The text of books whose authors shared them with Paite Daily and agreed that the text may be in the open dataset. ${rows.length} books, ${total} passages.

- **Source:** books shared by their authors on Paite Daily (${SITE}/books).
- **Licence:** CC BY 4.0 (\`${LICENCE}\`), as each author agreed. Each line also carries its own \`licence\` and \`credit\`.
- **Credit:** use the \`credit\` field of the line you use, for example: ${rows[0]?.credit ?? `"<title>" by <author> (<year>), Paite Open Language Data via Paite Daily (paite.lamkalabs.com), CC BY 4.0`}

## How it was gathered

An author gave Paite Daily the book's PDF. A reviewer recorded whether the author agreed to the open dataset, and a second reviewer approved the book. The text was taken from the PDF, or for a scanned book read off the page pictures by an AI model (\`text_from: "ai-read-scan"\`; expect some reading mistakes), and cut into passages of up to about 4,000 characters. \`locator\` gives the page. **The original PDF files are not part of this dataset and are not downloadable**, by the authors' wish; \`url\` points to the book's reading page on Paite Daily when the author allowed online reading.

This folder is rebuilt from the site every night.

## Files

- \`books.jsonl\`: one line per book. Fields: \`id\`, \`title\`, \`author\`, \`year\`, \`language\` (\`pck\` Paite, \`en\` English, \`mixed\`), \`pages\`, \`text_from\`, \`url\`, \`rights_note\`, \`licence\`, \`credit\`, \`passages\`.
- \`passages.jsonl\`: one line per passage. Fields: \`id\` (\`book:<book>:<ordinal>\`), \`book\`, \`ordinal\`, \`locator\`, \`language\`, \`text\`, \`licence\`, \`credit\`.

## Books

| id | Title | Author | Year | Language | Pages | Passages |
|---|---|---|---|---|---|---|
${rows.map((r) => `| ${r.id} | ${mdCell(r.title)} | ${mdCell(r.author)} | ${mdCell(r.year)} | ${r.language} | ${r.pages} | ${r.passages} |`).join("\n")}
`;
}

/** Git's blob id for these bytes: what GitHub reports as a file's sha. Lets us skip unchanged files of any size. */
export async function gitBlobSha(bytes: Uint8Array): Promise<string> {
  const head = new TextEncoder().encode(`blob ${bytes.length}\0`);
  const all = new Uint8Array(head.length + bytes.length);
  all.set(head);
  all.set(bytes, head.length);
  const d = new Uint8Array(await crypto.subtle.digest("SHA-1", all));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function base64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export type CollectionsResult = { files: { path: string; items: number; bytes: number; written: boolean }[] };

/**
 * Writes the collection files to the dataset repo. dryRun builds them and reports paths and counts
 * without touching GitHub. Returns null when nothing changed (so the nightly job logs no row).
 * A collection with no items is skipped while its folder does not exist yet.
 */
export async function exportCollections(env: Env, fetcher: typeof fetch, opts: { dryRun?: boolean } = {}): Promise<CollectionsResult | null> {
  const files = renderCollections(await loadCollections(env));
  const enc = new TextEncoder();
  if (opts.dryRun) return { files: files.map((f) => ({ path: f.path, items: f.items, bytes: enc.encode(f.content).length, written: false })) };

  const headers = { authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: "application/vnd.github+json", "user-agent": "paite-daily" };
  const base = `https://api.github.com/repos/${env.CORPUS_REPO}/contents/`;
  const ref = `?ref=${encodeURIComponent(env.CORPUS_BRANCH)}`;
  const out: CollectionsResult["files"] = [];
  for (const folder of [...new Set(files.map((f) => f.path.split("/")[0]))]) {
    const mine = files.filter((f) => f.path.startsWith(folder + "/"));
    // One listing per folder gives every file's blob sha (works for files of any size).
    const list = await fetcher(base + folder + ref, { headers, signal: AbortSignal.timeout(15_000) });
    if (!list.ok && list.status !== 404) throw new Error(`GitHub GET ${folder} ${list.status}`);
    const have = new Map(list.ok ? ((await list.json()) as { path: string; sha: string }[]).map((x) => [x.path, x.sha]) : []);
    if (!have.size && mine.every((f) => f.items === 0)) continue;
    for (const f of mine) {
      const bytes = enc.encode(f.content);
      const old = have.get(f.path);
      const written = old !== (await gitBlobSha(bytes));
      if (written) {
        const res = await fetcher(base + f.path, {
          method: "PUT",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ message: `${folder}: update ${f.path.split("/")[1]} (${f.items})`, content: base64(bytes), branch: env.CORPUS_BRANCH, sha: old }),
          signal: AbortSignal.timeout(20_000),
        });
        if (!res.ok) throw new Error(`GitHub PUT ${f.path} ${res.status}`);
      }
      out.push({ path: f.path, items: f.items, bytes: bytes.length, written });
    }
  }
  return out.some((f) => f.written) ? { files: out } : null;
}
