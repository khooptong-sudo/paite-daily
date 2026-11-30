import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { call, fakeDeps, NOW } from "./helpers";

// Books (src/books.ts, plans/books.md): upload in parts, text per page, public reading after approval.
const REV = "rev@example.org";
const as = (who: string | null = REV) => fakeDeps({ now: () => NOW, verifyReviewer: async () => who });
const post = (path: string, body: unknown, who: string | null = REV) => call(path, { method: "POST", body: JSON.stringify(body) }, as(who));
const put = (path: string, body: BodyInit, who: string | null = REV) => call(path, { method: "PUT", body }, as(who));
const get = (path: string, who: string | null = null, headers: Record<string, string> = {}) => call(path, { headers }, as(who));
const pdf = (n = 3000) => { const b = new Uint8Array(n).fill(32); b.set(new TextEncoder().encode("%PDF-1.7\n"), 0); return b; };

async function addBook(o: Record<string, unknown> = {}) {
  const bytes = pdf();
  const s = await post("/review/api/books/start", { title: "Tanglai Lumsuang", author: "A. Writer", year: "2014", language: "pck", readable: true, pages: 3, pageW: 792, pageH: 612, spreads: true, scanned: false, size: bytes.length, ...o });
  expect(s.status).toBe(200);
  const { id, sourceId } = await s.json<{ id: number; sourceId: number }>();
  const p = await put(`/review/api/books/part?id=${id}&n=1`, bytes);
  expect(p.status).toBe(200);
  const part = await p.json<{ partNumber: number; etag: string }>();
  const f = await post("/review/api/books/finish", { id, parts: [part] });
  expect(f.status).toBe(200);
  const { slug } = await f.json<{ slug: string }>();
  return { id, sourceId, slug, bytes };
}

describe("adding a book", () => {
  it("uploads in parts, stores text per page, and keeps it as a pending wiki source", async () => {
    const { id, sourceId, slug } = await addBook();
    expect(slug).toBe(`tanglai-lumsuang-${id}`);
    expect(await env.WIKI_FILES.get(`books/${id}.pdf`)).not.toBeNull();
    expect((await post("/review/api/books/text", { id, page: 2, text: "Kei hong pai.\n\nA nih na." })).status).toBe(200);
    expect((await post("/review/api/books/text", { id, page: 2, text: "again" })).status).toBe(200); // a page is added once
    const st = await (await get(`/review/api/books/status?id=${id}`, REV)).json<{ pagesDone: number[]; sourceStatus: string }>();
    expect(st.pagesDone).toEqual([2]);
    expect(st.sourceStatus).toBe("pending");
    const src = await env.WIKI.prepare("SELECT kind, rights, exportable, status FROM kb_sources WHERE id = ?1").bind(sourceId).first<Record<string, unknown>>();
    expect(src).toMatchObject({ kind: "book", rights: "permission", exportable: 0, status: "pending" });
    const chunks = await env.WIKI.prepare("SELECT locator, text FROM kb_chunks WHERE source_id = ?1").bind(sourceId).all<{ locator: string; text: string }>();
    expect(chunks.results.map((c) => c.locator)).toEqual(["page 2"]);
  });
  it("counts a blank page as done without adding a passage", async () => {
    const { id, sourceId } = await addBook({ title: "With Blanks" });
    expect((await post("/review/api/books/text", { id, page: 3, text: "   " })).status).toBe(200);
    expect((await post("/review/api/books/text", { id, page: 1, text: "[Blank page]" })).status).toBe(200);
    const st = await (await get(`/review/api/books/status?id=${id}`, REV)).json<{ pagesDone: number[] }>();
    expect(st.pagesDone).toEqual([1, 3]);
    expect(await env.WIKI.prepare("SELECT COUNT(*) AS n FROM kb_chunks WHERE source_id = ?1").bind(sourceId).first("n")).toBe(0);
  });
  it("keeps taking unread pages after the book is approved, but not after it is rejected", async () => {
    const { id, sourceId } = await addBook({ title: "Approved Early" });
    expect((await post("/review/api/books/text", { id, page: 1, text: "First page." })).status).toBe(200);
    await env.WIKI.prepare("UPDATE kb_sources SET status = 'approved' WHERE id = ?1").bind(sourceId).run();
    expect((await post("/review/api/books/text", { id, page: 2, text: "Second page, read after approval." })).status).toBe(200);
    const rows = await env.WIKI.prepare("SELECT ordinal, locator FROM kb_chunks WHERE source_id = ?1 ORDER BY ordinal").bind(sourceId).all<{ ordinal: number; locator: string }>();
    expect(rows.results.map((r) => r.locator)).toEqual(["page 1", "page 2"]);
    expect(rows.results.map((r) => r.ordinal)).toEqual([1, 2]);
    await env.WIKI.prepare("UPDATE kb_sources SET status = 'rejected' WHERE id = ?1").bind(sourceId).run();
    expect((await post("/review/api/books/text", { id, page: 3, text: "Third." })).status).toBe(409);
  });
  it("records the author's consent to the open dataset", async () => {
    const { sourceId } = await addBook({ cc: true });
    expect(await env.WIKI.prepare("SELECT exportable FROM kb_sources WHERE id = ?1").bind(sourceId).first("exportable")).toBe(1);
  });
  it("refuses non-PDFs, strangers, and a wrong size", async () => {
    expect((await post("/review/api/books/start", { title: "X", author: "Y", language: "pck", pages: 1, pageW: 1, pageH: 1, size: 10 }, null)).status).toBe(401);
    const s = await (await post("/review/api/books/start", { title: "Odd", author: "Y", language: "pck", pages: 1, pageW: 1, pageH: 1, size: 100 })).json<{ id: number }>();
    expect((await put(`/review/api/books/part?id=${s.id}&n=1`, new TextEncoder().encode("<html>not a pdf</html>"))).status).toBe(400);
    const p = await (await put(`/review/api/books/part?id=${s.id}&n=1`, pdf(50))).json<{ partNumber: number; etag: string }>();
    expect((await post("/review/api/books/finish", { id: s.id, parts: [p] })).status).toBe(409); // 50 bytes, not the 100 promised
  });
});

describe("reading a book", () => {
  it("is hidden until its source is approved, then on the shelf with a reader and byte ranges", async () => {
    const { slug, sourceId, bytes } = await addBook({ title: "Rock of Ages" });
    expect((await get(`/books/${slug}`)).status).toBe(404);
    expect((await get(`/books/${slug}`, REV)).status).toBe(200); // reviewers can preview
    await env.WIKI.prepare("UPDATE kb_sources SET status = 'approved' WHERE id = ?1").bind(sourceId).run();
    const shelf = await (await get("/books")).text();
    expect(shelf).toContain(`href="/books/${slug}"`);
    const page = await (await get(`/books/${slug}`)).text();
    expect(page).toContain('id="reader"');
    expect(page).toContain("/reader.js");
    const whole = await get(`/books/${slug}/file`);
    expect(whole.status).toBe(200);
    expect(whole.headers.get("accept-ranges")).toBe("bytes");
    expect(whole.headers.get("content-type")).toBe("application/pdf");
    const part = await get(`/books/${slug}/file`, null, { Range: "bytes=0-8" });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe(`bytes 0-8/${bytes.length}`);
    expect(await part.text()).toBe("%PDF-1.7\n");
    expect((await get(`/books/${slug}/file`, null, { Range: `bytes=${bytes.length + 5}-` })).status).toBe(416);
  });
  it("a book the author did not open for reading never shows publicly", async () => {
    const { slug, sourceId } = await addBook({ title: "Private One", readable: false });
    await env.WIKI.prepare("UPDATE kb_sources SET status = 'approved' WHERE id = ?1").bind(sourceId).run();
    expect((await get(`/books/${slug}`)).status).toBe(404);
    expect((await get(`/books/${slug}/file`)).status).toBe(404);
    expect(await (await get("/books")).text()).not.toContain(slug);
  });
});
