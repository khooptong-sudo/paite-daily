import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { logged } from "../src/export";
import { runOffsite } from "../src/offsite";

const NOW = Date.UTC(2026, 11, 7, 3, 30);
const CFG = { B2_KEY_ID: "KEYID123", B2_APP_KEY: "SECRETAPPKEY456", B2_ENDPOINT: "https://s3.example.test", B2_BUCKET: "bk", B2_REGION: "us-east-005" };
const cfg = () => ({ ...env, ...CFG }) as typeof env;

// A tiny fake B2: stores PUT sizes, answers HEAD, lists a prefix and deletes, recording every request.
function fakeB2(initial: Record<string, number> = {}, failWith?: number) {
  const store = new Map(Object.entries(initial));
  const seen: Request[] = [];
  const fetcher = (async (input: Request) => {
    const req = input as Request;
    seen.push(req.clone());
    if (failWith) return new Response("<Error>denied</Error>", { status: failWith });
    const u = new URL(req.url);
    const key = decodeURIComponent(u.pathname.replace(/^\/bk\/?/, ""));
    if (req.method === "PUT") { store.set(key, (await req.arrayBuffer()).byteLength); return new Response(null, { status: 200 }); }
    if (req.method === "DELETE") { store.delete(key); return new Response(null, { status: 204 }); }
    if (req.method === "HEAD") return store.has(key) ? new Response(null, { status: 200, headers: { "content-length": String(store.get(key)) } }) : new Response(null, { status: 404 });
    const prefix = u.searchParams.get("prefix") ?? "";
    const keys = [...store.keys()].filter((k) => k.startsWith(prefix));
    return new Response(`<ListBucketResult>${keys.map((k) => `<Contents><Key>${k.replace(/&/g, "&amp;")}</Key></Contents>`).join("")}</ListBucketResult>`);
  }) as unknown as typeof fetch;
  return { store, seen, fetcher };
}
const clearBucket = async (b: R2Bucket) => { for (const o of (await b.list()).objects) await b.delete(o.key); };

beforeEach(async () => {
  await clearBucket(env.AUDIO);
  await clearBucket(env.WIKI_FILES);
  await env.DB.prepare("DELETE FROM offsite_copies").run();
  await env.AUDIO.put("backups/2026-12-07.json.gz", "dbdump");
  await env.WIKI_FILES.put("backups/2026-12-06.json.gz", "wikidump-older");
});

describe("off-site backup", () => {
  it("fails loudly, naming the missing settings, without calling B2", async () => {
    const b2 = fakeB2();
    // A machine with B2 settings in .dev.vars must not count as configured here.
    await expect(runOffsite({ ...env, B2_KEY_ID: "", B2_APP_KEY: "", B2_ENDPOINT: "", B2_BUCKET: "", B2_REGION: "" } as typeof env, NOW, b2.fetcher))
      .rejects.toThrow("missing B2_KEY_ID, B2_APP_KEY, B2_ENDPOINT, B2_BUCKET, B2_REGION");
    await expect(runOffsite({ ...cfg(), B2_BUCKET: "" } as typeof env, NOW, b2.fetcher)).rejects.toThrow(/missing B2_BUCKET$/);
    await expect(runOffsite({ ...cfg(), B2_APP_KEY: undefined } as unknown as typeof env, NOW, b2.fetcher)).rejects.toThrow(/missing B2_APP_KEY$/);
    expect(b2.seen).toHaveLength(0);
  });
  it("a missing setting is logged as a failed run, never with a secret value", async () => {
    await env.DB.prepare("DELETE FROM job_runs WHERE job = 'offsite'").run();
    const b2 = fakeB2();
    await logged(env, "offsite", () => runOffsite({ ...cfg(), B2_ENDPOINT: "" } as typeof env, NOW, b2.fetcher));
    const row = await env.DB.prepare("SELECT ok, detail FROM job_runs WHERE job = 'offsite' ORDER BY id DESC").first<{ ok: number; detail: string }>();
    expect(row?.ok).toBe(0);
    expect(row?.detail).toContain("missing B2_ENDPOINT");
    expect(row?.detail).not.toContain("SECRETAPPKEY456");
  });
  it("copies dumps and files once, again only when the etag changes", async () => {
    await env.AUDIO.put("clip.mp3", "audio-bytes");
    await env.WIKI_FILES.put("books/a.pdf", "pdf");
    const b2 = fakeB2();
    const r = await runOffsite(cfg(), NOW, b2.fetcher);
    expect(r).toMatchObject({ dumps: 2, files: 2, remaining: 0, deleted: 0 });
    expect([...b2.store.keys()].sort()).toEqual(["db/2026-12-07.json.gz", "files/audio/clip.mp3", "files/wiki/books/a.pdf", "wiki/2026-12-06.json.gz"]);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM offsite_copies").first<{ n: number }>())!.n).toBe(2);
    const again = await runOffsite(cfg(), NOW, b2.fetcher);
    expect(again).toMatchObject({ dumps: 0, files: 0 });
    await env.AUDIO.put("clip.mp3", "changed-bytes!");
    expect(await runOffsite(cfg(), NOW, b2.fetcher)).toMatchObject({ dumps: 0, files: 1 });
    expect(b2.store.get("files/audio/clip.mp3")).toBe(14);
  });
  it("copies at most 150 objects a night and reports the rest", async () => {
    for (let i = 0; i < 160; i++) await env.AUDIO.put(`f/${String(i).padStart(3, "0")}`, "x");
    const b2 = fakeB2();
    expect(await runOffsite(cfg(), NOW, b2.fetcher)).toMatchObject({ files: 150, remaining: 10 });
    expect(await runOffsite(cfg(), NOW, b2.fetcher)).toMatchObject({ files: 10, remaining: 0 });
  });
  it("keeps 30 days of dumps and every dump dated the 1st", async () => {
    const old = ["2026-10-01", "2026-10-15", "2026-11-06", "2026-11-07", "2026-11-20"];
    const b2 = fakeB2(Object.fromEntries(old.flatMap((d) => [[`db/${d}.json.gz`, 1], [`wiki/${d}.json.gz`, 1]])));
    const r = await runOffsite(cfg(), NOW, b2.fetcher);
    expect(r!.deleted).toBe(4); // 10-15 and 11-06 in each folder
    expect(b2.store.has("db/2026-10-15.json.gz")).toBe(false);
    expect(b2.store.has("wiki/2026-11-06.json.gz")).toBe(false);
    for (const d of ["2026-10-01", "2026-11-07", "2026-11-20"]) expect(b2.store.has(`db/${d}.json.gz`)).toBe(true);
  });
  it("encodes keys with spaces and & in URLs, and reads escaped keys back from listings", async () => {
    await env.WIKI_FILES.put("originals/Mualpi Khua & Ah.pdf", "pdf");
    const b2 = fakeB2({ "db/2026-10-02 & x.json.gz": 1 });
    const r = await runOffsite(cfg(), NOW, b2.fetcher);
    expect(b2.store.has("files/wiki/originals/Mualpi Khua & Ah.pdf")).toBe(true);
    expect(b2.seen.some((q) => q.url.includes("Mualpi%20Khua%20%26%20Ah.pdf"))).toBe(true);
    expect(b2.store.has("db/2026-10-02 & x.json.gz")).toBe(true); // not a dated dump name, so never deleted
    expect(r!.files).toBe(1);
  });
  it("signs requests with path-style URLs", async () => {
    const b2 = fakeB2();
    await runOffsite(cfg(), NOW, b2.fetcher);
    expect(b2.seen.length).toBeGreaterThan(0);
    for (const q of b2.seen) {
      expect(q.headers.get("authorization")).toMatch(/^AWS4-HMAC-SHA256/);
      expect(q.url.startsWith("https://s3.example.test/bk/")).toBe(true);
    }
  });
  it("tries an upload again once when the connection drops, then names the file", async () => {
    const b2 = fakeB2();
    let drops = 1;
    const flaky = (async (req: Request) => {
      if (req.method === "PUT" && drops-- > 0) throw new Error("Network connection lost.");
      return b2.fetcher(req);
    }) as unknown as typeof fetch;
    expect(await runOffsite(cfg(), NOW, flaky)).toMatchObject({ dumps: 2 });
    const dead = (async (req: Request) => {
      if (req.method === "PUT") throw new Error("Network connection lost.");
      return fakeB2().fetcher(req);
    }) as unknown as typeof fetch;
    const err = await runOffsite(cfg(), NOW, dead).catch((e) => String(e));
    expect(err).toContain("db/2026-12-07.json.gz");
    expect(err).toContain("failed twice");
  });
  it("throws on a 403 without leaking the secret, and logged records the failure", async () => {
    const b2 = fakeB2({}, 403);
    const err = await runOffsite(cfg(), NOW, b2.fetcher).catch((e) => String(e));
    expect(err).toContain("403");
    expect(err).not.toContain("SECRETAPPKEY456");
    expect(err).not.toContain("KEYID123");
    await logged(cfg(), "offsite", () => runOffsite(cfg(), NOW, b2.fetcher));
    const row = await env.DB.prepare("SELECT ok FROM job_runs WHERE job = 'offsite' ORDER BY id DESC").first<{ ok: number }>();
    expect(row!.ok).toBe(0);
  });
  it("sends a big book in parts, retries a dropped part alone, and completes the upload", async () => {
    const size = 70 * 1024 * 1024 + 123;
    await env.WIKI_FILES.put("books/big.pdf", new Uint8Array(size), { httpMetadata: { contentType: "application/pdf" } });
    const parts = new Map<number, number>(); const calls: string[] = []; let dropped = false; let completed = "";
    const fetcher = (async (req: Request) => {
      const u = new URL(req.url); const pn = u.searchParams.get("partNumber");
      if (u.pathname.endsWith("/books/big.pdf")) {
        calls.push(`${req.method} ${u.search}`);
        if (req.method === "POST" && u.searchParams.has("uploads")) return new Response("<InitiateMultipartUploadResult><UploadId>up&amp;1</UploadId></InitiateMultipartUploadResult>");
        if (req.method === "PUT" && pn) {
          expect(u.searchParams.get("uploadId")).toBe("up&1");
          if (pn === "2" && !dropped) { dropped = true; throw new Error("Network connection lost."); }
          parts.set(Number(pn), (await req.arrayBuffer()).byteLength);
          return new Response(null, { headers: { etag: `"e${pn}"` } });
        }
        if (req.method === "POST") { completed = await req.text(); return new Response("<CompleteMultipartUploadResult/>"); }
      }
      return fakeB2().fetcher(req);
    }) as unknown as typeof fetch;
    const r = await runOffsite(cfg(), NOW, fetcher);
    expect([...parts.keys()].sort()).toEqual([1, 2, 3]);
    expect([...parts.values()].reduce((a, b) => a + b, 0)).toBe(size);
    expect(completed).toContain('<PartNumber>3</PartNumber><ETag>"e3"</ETag>');
    expect(calls.filter((c) => c.startsWith("PUT ?partNumber=2"))).toHaveLength(2);
    expect(calls.some((c) => c.startsWith("PUT ") && !c.includes("partNumber"))).toBe(false);
    expect(r.files).toBeGreaterThanOrEqual(1);
  });
  it("aborts the upload when a part keeps failing, and names the part", async () => {
    await env.WIKI_FILES.put("books/big.pdf", new Uint8Array(65 * 1024 * 1024));
    let aborted = false;
    const fetcher = (async (req: Request) => {
      const u = new URL(req.url);
      if (u.pathname.endsWith("/books/big.pdf")) {
        if (req.method === "POST" && u.searchParams.has("uploads")) return new Response("<UploadId>u2</UploadId>");
        if (req.method === "PUT") throw new Error("Network connection lost.");
        if (req.method === "DELETE") { aborted = true; return new Response(null, { status: 204 }); }
      }
      return fakeB2().fetcher(req);
    }) as unknown as typeof fetch;
    await expect(runOffsite(cfg(), NOW, fetcher)).rejects.toThrow(/books\/big\.pdf part 1/);
    expect(aborted).toBe(true);
  });
});
