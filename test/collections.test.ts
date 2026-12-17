import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { exportCollections, gitBlobSha, loadCollections, renderCollections } from "../src/collections";

const decode = (b64: string) => new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));

async function source(o: { title: string; author?: string | null; kind?: string; rights?: string; exportable?: number; status?: string; url?: string | null; year?: string | null }, passages: string[]) {
  const row = await env.WIKI.prepare(
    `INSERT INTO kb_sources (kind, title, author, year, url, language, rights, rights_note, exportable, trust, status, r2_key, added_by, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, 'pck', ?6, 'note', ?7, 2, ?8, 'raw/secret-original.pdf', 'owner@example.org', 1, 1) RETURNING id`,
  ).bind(o.kind ?? "article", o.title, o.author ?? "Pu Author", o.year ?? "2020", o.url ?? null, o.rights ?? "permission", o.exportable ?? 1, o.status ?? "approved").first<{ id: number }>();
  for (const [i, t] of passages.entries()) {
    await env.WIKI.prepare("INSERT INTO kb_chunks (source_id, ordinal, locator, text, sha256) VALUES (?1, ?2, ?3, ?4, 'x')").bind(row!.id, i, `p. ${i + 1}`, t).run();
  }
  return row!.id;
}

async function book(title: string, sourceId: number, o: { status?: string; readable?: number } = {}) {
  const r = await env.DB.prepare(
    `INSERT INTO books (slug, title, author, year, language, kb_source_id, r2_key, size, pages, page_w, page_h, readable, status, added_by, created_at, updated_at)
     VALUES (?1, ?2, 'Pi Writer', '2019', 'pck', ?3, 'books/77.pdf', 100, 12, 600, 800, ?4, ?5, 'owner@example.org', 1, 1) RETURNING id`,
  ).bind(`${title.toLowerCase().replace(/ /g, "-")}-1`, title, sourceId, o.readable ?? 1, o.status ?? "ready").first<{ id: number }>();
  return r!.id;
}

const files = async () => Object.fromEntries(renderCollections(await loadCollections(env)).map((f) => [f.path, f]));
const lines = (s: string) => s.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));

describe("collections export", () => {
  beforeEach(async () => {
    await env.WIKI.prepare("DELETE FROM kb_chunks").run();
    await env.WIKI.prepare("DELETE FROM kb_sources").run();
    await env.DB.prepare("DELETE FROM books").run();
    await env.DB.prepare("DELETE FROM word_links").run();
  });

  it("exports only approved, exportable, non-site sources, with licence and credit", async () => {
    const ok = await source({ title: "Paite Te Kuate", author: "Pu Valte", url: "/writings/paite-te-kuate-1" }, ["Kum 1903 in...", "Laimal..."]);
    await source({ title: "Private", exportable: 0 }, ["no"]);
    await source({ title: "Pending", status: "pending" }, ["no"]);
    await source({ title: "Withdrawn", status: "withdrawn" }, ["no"]);
    await source({ title: "Site", kind: "site", rights: "open" }, ["no"]);
    const f = await files();
    const meta = lines(f["wiki/sources.jsonl"].content);
    expect(meta).toHaveLength(1);
    expect(meta[0]).toMatchObject({
      id: `wiki:${ok}`, title: "Paite Te Kuate", author: "Pu Valte", year: "2020", rights_note: "note", licence: "CC-BY-4.0",
      url: "https://paite.lamkalabs.com/writings/paite-te-kuate-1", passages: 2,
    });
    expect(meta[0].credit).toBe('"Paite Te Kuate" by Pu Valte (2020), Paite Open Language Data via Paite Daily (paite.lamkalabs.com), CC BY 4.0');
    const p = lines(f["wiki/passages.jsonl"].content);
    expect(p.map((x) => [x.id, x.locator, x.text])).toEqual([[`wiki:${ok}:0`, "p. 1", "Kum 1903 in..."], [`wiki:${ok}:1`, "p. 2", "Laimal..."]]);
    expect(p[0]).toMatchObject({ source: `wiki:${ok}`, licence: "CC-BY-4.0", language: "pck" });
    expect(f["wiki/README.md"].content).toContain("1 sources, 2 passages");
    expect(f["wiki/README.md"].content).toContain("CC BY 4.0");
    expect(JSON.stringify(f)).not.toMatch(/Private|Pending|Withdrawn|"Site"|secret-original/);
  });

  it("puts a book's text in books/ (not wiki/) and never exposes the PDF", async () => {
    const sid = await source({ title: "Lai Bu", kind: "book" }, ["Page one text.", "Page two text."]);
    const closed = await source({ title: "Closed Book", kind: "book", exportable: 0 }, ["secret"]);
    const uploading = await source({ title: "Half Up", kind: "book" }, ["half"]);
    const id = await book("Lai Bu", sid);
    await book("Closed Book", closed);
    await book("Half Up", uploading, { status: "uploading" });
    const f = await files();
    expect(lines(f["wiki/sources.jsonl"].content)).toEqual([]); // book sources stay out of wiki/
    const meta = lines(f["books/books.jsonl"].content);
    expect(meta).toHaveLength(1);
    expect(meta[0]).toMatchObject({ id: `book:${id}`, title: "Lai Bu", author: "Pi Writer", year: "2019", pages: 12, licence: "CC-BY-4.0", url: "https://paite.lamkalabs.com/books/lai-bu-1", passages: 2, text_from: "pdf-text" });
    expect(lines(f["books/passages.jsonl"].content).map((x) => x.id)).toEqual([`book:${id}:0`, `book:${id}:1`]);
    expect(f["books/README.md"].content).toContain("not downloadable");
    const all = JSON.stringify(f);
    expect(all).not.toMatch(/\.pdf|r2_key|cover_key|secret|Half Up/);
  });

  it("gives no reading link for a book the author did not open to readers", async () => {
    const sid = await source({ title: "Hidden", kind: "book" }, ["t"]);
    await book("Hidden", sid, { readable: 0 });
    expect(lines((await files())["books/books.jsonl"].content)[0].url).toBeNull();
  });

  it("dry run lists every file with counts and touches nothing", async () => {
    await source({ title: "A" }, ["one", "two", "three"]);
    const fetcher = (async () => { throw new Error("no network in a dry run"); }) as typeof fetch;
    const r = await exportCollections(env, fetcher, { dryRun: true });
    expect(r!.files.map((x) => [x.path, x.items])).toEqual([
      ["wiki/sources.jsonl", 1], ["wiki/passages.jsonl", 3], ["wiki/README.md", 1],
      ["books/books.jsonl", 0], ["books/passages.jsonl", 0], ["books/README.md", 0],
      ["proverbs/proverbs.jsonl", 0], ["proverbs/README.md", 0],
      ["words/same-opposite.jsonl", 0], ["words/README.md", 0],
      ["songs/songs.jsonl", 0], ["songs/README.md", 0],
      ["style/rules.jsonl", 0], ["style/README.md", 0],
    ]);
    expect(r!.files.every((x) => !x.written)).toBe(true);
  });

  it("writes changed files only, skips an empty collection with no folder, and reruns as a no-op", async () => {
    await source({ title: "A" }, ["one"]);
    const repo = new Map<string, string>(); // path -> bytes
    const puts: { path: string; body: { message: string; content: string; branch: string; sha?: string } }[] = [];
    const fetcher = (async (input: RequestInfo, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.url;
      const path = url.split("/contents/")[1].split("?")[0];
      if (init?.method === "PUT") {
        const body = JSON.parse(init.body as string);
        puts.push({ path, body });
        repo.set(path, decode(body.content));
        return new Response("{}", { status: 201 });
      }
      const inFolder = [...repo.keys()].filter((k) => k.startsWith(path + "/"));
      if (!inFolder.length) return new Response("not found", { status: 404 });
      const list = await Promise.all(inFolder.map(async (k) => ({ path: k, sha: await gitBlobSha(new TextEncoder().encode(repo.get(k)!)) })));
      return Response.json(list);
    }) as typeof fetch;

    const r = await exportCollections(env, fetcher);
    expect(puts.map((p) => p.path)).toEqual(["wiki/sources.jsonl", "wiki/passages.jsonl", "wiki/README.md"]); // books/ empty and absent
    expect(puts[0].body.branch).toBe(env.CORPUS_BRANCH);
    expect(r!.files.every((f) => f.written)).toBe(true);

    expect(await exportCollections(env, fetcher)).toBeNull(); // nothing changed
    expect(puts).toHaveLength(3);

    // withdrawing the source rewrites the files without it, and sends the old sha
    await env.WIKI.prepare("UPDATE kb_sources SET status = 'withdrawn'").run();
    await exportCollections(env, fetcher);
    expect(puts).toHaveLength(6);
    expect(puts[3].body.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(repo.get("wiki/sources.jsonl")).toBe("");
  });

  it("computes git blob ids like git does", async () => {
    // `printf 'hello\n' | git hash-object --stdin`
    expect(await gitBlobSha(new TextEncoder().encode("hello\n"))).toBe("ce013625030ba8dba906f756967f9e9ca394464a");
  });

  it("a failed PUT fails the job", async () => {
    await source({ title: "A" }, ["one"]);
    const fetcher = (async (_u: RequestInfo, init?: RequestInit) => new Response("x", { status: init?.method === "PUT" ? 500 : 404 })) as typeof fetch;
    await expect(exportCollections(env, fetcher)).rejects.toThrow("GitHub PUT wiki/sources.jsonl 500");
  });
});
