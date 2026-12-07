import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { renderAbout } from "../src/about";
import { runNightly } from "../src/export";
import { buildManifest, checkDataset, clearZenodoCache, nextVersion, prepareSnapshot, releaseNotes, sha256Hex, updateMetadata, zenodoLatest, type Counts } from "../src/snapshot";
import { call, fakeDeps, NOW } from "./helpers";

const enc = new TextEncoder();
const ZEN = `{\n  "title": "Paite Open Language Data",\n  "contributors": [\n    {"name": "Samte, John", "type": "DataCollector"}\n  ],\n  "license": "cc-by-4.0"\n}\n`;
const CFF = `title: "Paite Open Language Data"\ndate-released: 2026-11-23\nversion: 1.4.0\n`;
const row = (o: object) => JSON.stringify(o) + "\n";
const COMMUNITY = row({ id: "community:1", english: "Hello", paite: "Dam maw", licence: "CC0-1.0" }) + row({ id: "community:2", english: "Bye", paite: "Dam ta", licence: "CC-BY-4.0" });
const STATS_140: Counts = { sentences: 1, cc0: 1, ccby: 0, recordings: 62, oral: 0, words: 2093, dictionary: 23006, entities: 0, facts: 0, parallel: 56101, monolingual: 31104 };

function cleanFiles(): Record<string, string> {
  return {
    ".zenodo.json": ZEN, "CITATION.cff": CFF, "README.md": "# Paite", "LICENSE": "x",
    "community/verified-1-2.jsonl": COMMUNITY,
    "audio/recordings.jsonl": row({ id: "audio:5", file: "audio/5.webm", paite: "Dam maw" }),
    "audio/5.webm": "AUDIO", "glossary.json": JSON.stringify({ entries: [{ paite: "A", english: "Their" }] }),
    "dictionary/paite-english-dictionary.json": JSON.stringify({ dictionary: [{ english: "Aback", paite: "x" }, { english: "B", paite: "y" }] }),
    "training/parallel.jsonl": "a\nb\nc\n", "training/monolingual.jsonl": "a\nb\n",
  };
}

/** A fake GitHub: git data API, releases and tags. Records every release request. */
function github(files: Record<string, string>, opts: { releases?: object[]; tags?: string[] } = {}) {
  const repo = new Map(Object.entries(files));
  const blobs = new Map<string, string>();
  const releases: Record<string, unknown>[] = (opts.releases ?? [{ id: 1, tag_name: "v1.4.0", draft: false, html_url: "https://github.com/x/releases/tag/v1.4.0", published_at: "2026-11-23T00:00:00Z" }]) as Record<string, unknown>[];
  const releaseCalls: { method: string; url: string; body: Record<string, unknown> | null }[] = [];
  const log: string[] = [];
  let pending: { path: string; sha: string }[] = [];
  let head = 1;
  const sha = async (t: string) => (await sha256Hex(enc.encode(t))).slice(0, 40);
  const fetcher = (async (input: RequestInfo, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.url;
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(init.body as string) : null;
    const p = /\/repos\/[^/]+\/[^/]+\/(.*)/.exec(url)?.[1] ?? "";
    log.push(`${method} ${p}`);
    const ok = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
    if (/releases|publish/.test(p) && method !== "GET") releaseCalls.push({ method, url, body });
    if (p.startsWith("git/ref/heads/")) return ok({ object: { sha: `head${head}` } });
    if (/^git\/commits\/head/.test(p) && method === "GET") return ok({ tree: { sha: `tree${head}` } });
    if (p.startsWith("git/trees/") && method === "GET") {
      const tree = [];
      for (const [path, t] of repo) { const s = await sha(t); blobs.set(s, t); tree.push({ path, type: "blob", sha: s, size: enc.encode(t).length }); }
      return ok({ truncated: false, tree });
    }
    if (p.startsWith("git/blobs/") && method === "GET") { const t = blobs.get(p.slice(10)); return t === undefined ? new Response("", { status: 404 }) : new Response(t); }
    if (p === "git/blobs" && method === "POST") { const s = await sha(body.content); blobs.set(s, body.content); return ok({ sha: s }); }
    if (p === "git/trees" && method === "POST") { pending = body.tree; return ok({ sha: "newtree" }); }
    if (p === "git/commits" && method === "POST") return ok({ sha: `head${head + 1}` });
    if (p.startsWith("git/refs/heads/") && method === "PATCH") { for (const x of pending) repo.set(x.path, blobs.get(x.sha)!); head++; return ok({}); }
    if (p === "releases?per_page=100") return ok(releases);
    if (p === "releases" && method === "POST") { const r = { id: 100 + releases.length, html_url: `https://github.com/x/releases/tag/${body.tag_name}`, published_at: null, ...body }; releases.push(r); return ok(r, 201); }
    if (/^releases\/\d+$/.test(p) && method === "PATCH") { const r = releases.find((x) => x.id === Number(p.slice(9)))!; Object.assign(r, body); return ok(r); }
    if (p === "tags?per_page=100") return ok((opts.tags ?? ["v1.4.0"]).map((name) => ({ name })));
    if (p.startsWith("contents/stats.json")) return ok({}, 404);
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { fetcher, repo, releases, releaseCalls, log };
}

beforeEach(async () => {
  await env.DB.exec("DELETE FROM snapshot_hashes");
  await clearZenodoCache();
});
const withdraw = (kind: string, id: string) => env.DB.prepare("INSERT INTO consents (kind, item_id, licence, terms, method, at, withdrawn_at) VALUES (?1, ?2, 'CC-BY-4.0', 't', 'checkbox', 1, 2)").bind(kind, id).run();

describe("checkDataset", () => {
  it("passes a clean tree and counts files", async () => {
    const r = await checkDataset(env, github(cleanFiles()).fetcher);
    expect(r).toMatchObject({ ok: true, problems: [], files: 11 });
  });
  it("flags a phone number with file and line, and an email", async () => {
    const f = cleanFiles();
    f["community/verified-1-2.jsonl"] = COMMUNITY + row({ id: "community:3", english: "Call 9876543210", paite: "x" }) + row({ id: "community:4", english: "mail me a@b.com", paite: "x" });
    const r = await checkDataset(env, github(f).fetcher);
    expect(r.ok).toBe(false);
    expect(r.problems.map((p) => [p.file, p.line, p.kind])).toEqual([["community/verified-1-2.jsonl", 3, "contact"], ["community/verified-1-2.jsonl", 4, "contact"]]);
  });
  it("flags an item whose consent was withdrawn (audio, oral, book, proverb ids) and a recording file", async () => {
    const f = cleanFiles();
    f["oral/recordings.jsonl"] = row({ id: "oral:7" });
    f["books/passages.jsonl"] = row({ id: "book:3:12", text: "x" });
    f["proverbs/proverbs.jsonl"] = row({ id: "proverb:9", paite: "x" });
    await withdraw("recording", "5"); await withdraw("oral_recording", "7"); await withdraw("book", "3"); await withdraw("proverb", "9");
    const r = await checkDataset(env, github(f).fetcher);
    expect(r.problems.filter((p) => p.kind === "withdrawn").map((p) => p.file)).toEqual(["audio/5.webm", "audio/recordings.jsonl", "books/passages.jsonl", "oral/recordings.jsonl", "proverbs/proverbs.jsonl"]);
  });
  it("does not claim to match community ids (they are sentence ids, not consent ids)", async () => {
    await withdraw("answer", "1");
    expect((await checkDataset(env, github(cleanFiles()).fetcher)).ok).toBe(true);
  });
  it("flags a stray top-level folder", async () => {
    const f = { ...cleanFiles(), "secret/notes.txt": "x" };
    const r = await checkDataset(env, github(f).fetcher);
    expect(r.problems).toEqual([{ file: "secret/notes.txt", kind: "stray", detail: expect.any(String) }]);
  });
});

describe("manifest, notes, versions", () => {
  it("manifest lines are sha256, two spaces, path; sorted; one per file", () => {
    const m = buildManifest([{ path: "b", sha256: "2" }, { path: "a/x", sha256: "1" }, { path: "a", sha256: "0" }]);
    expect(m).toBe("0  a\n1  a/x\n2  b\n");
  });
  it("notes carry live counts and the change since the previous stats", () => {
    const now: Counts = { ...STATS_140, sentences: 1900, recordings: 62, oral: 3, entities: 10, facts: 40 };
    const t = releaseNotes("1.5.0", now, { tag: "v1.4.0", counts: { ...STATS_140, sentences: 1648 } }, "abc123");
    expect(t).toContain("1,900 Paite–English sentence pairs");
    expect(t).toContain("3 oral histories");
    expect(t).toContain("10 Paite Wiki entities with 40 sourced facts");
    expect(t).toContain("What changed since 1.4.0:");
    expect(t).toContain("- Sentence pairs: 1,648 to 1,900 (+252)");
    expect(t).not.toContain("Voice recordings:");
    expect(t).toContain("manifest's own SHA-256 is abc123");
    expect(t).toContain("Rights holders can open an issue");
    expect(releaseNotes("1.5.0", now, { tag: "v1.4.0", counts: null }, "z")).toContain("were not recorded");
  });
  it("bumps minor for on-demand, major for yearly, and never reuses a tag", () => {
    expect(nextVersion("minor", ["v1.3.0", "v1.4.0"])).toBe("1.5.0");
    expect(nextVersion("yearly", ["v1.4.0"])).toBe("2.0.0");
    expect(nextVersion("minor", ["v1.4.0"], ["v1.4.0", "v1.5.0"])).toBe("1.6.0");
    expect(nextVersion("yearly", ["v1.4.0"], ["v1.4.0", "v2.0.0"])).toBe("2.1.0");
  });
  it("metadata bumps version and date and adds named contributors, never touching other lines", () => {
    const m = updateMetadata(ZEN, CFF, "1.5.0", "2026-12-08", ["Mang", "Samte, John"]);
    expect(m.cff).toBe(`title: "Paite Open Language Data"\ndate-released: 2026-12-08\nversion: 1.5.0\n`);
    const z = JSON.parse(m.zenodo);
    expect(z).toMatchObject({ version: "1.5.0", publication_date: "2026-12-08" });
    expect(z.contributors).toEqual([{ name: "Samte, John", type: "DataCollector" }, { name: "Mang", type: "DataCollector" }]);
    expect(JSON.parse(updateMetadata(m.zenodo, m.cff, "1.6.0", "2027-01-01").zenodo).version).toBe("1.6.0");
  });
});

describe("prepareSnapshot", () => {
  const assertOnlyDrafts = (gh: ReturnType<typeof github>) => {
    expect(gh.releaseCalls.length).toBeGreaterThan(0);
    for (const c of gh.releaseCalls) { expect(c.body?.draft).toBe(true); expect(c.url).not.toMatch(/publish/); expect(["POST", "PATCH"]).toContain(c.method); }
    expect(gh.log.filter((l) => /publish/i.test(l))).toEqual([]);
  };
  it("commits manifest, stats and metadata, then makes a draft; a second call updates the same draft", async () => {
    const gh = github(cleanFiles());
    const r = await prepareSnapshot(env, gh.fetcher, "minor", Date.UTC(2026, 11, 8));
    expect(r).toMatchObject({ ok: true, version: "1.5.0", tag: "v1.5.0", updated: false });
    expect(gh.releases).toHaveLength(2);
    expect(gh.releases[1]).toMatchObject({ draft: true, tag_name: "v1.5.0", target_commitish: "head2" });
    expect(String(gh.releases[1].body)).toContain("2 Paite–English sentence pairs");
    const manifest = gh.repo.get("MANIFEST.sha256")!;
    expect(manifest.split("\n").filter(Boolean).map((l) => l.split("  ")[1])).toEqual(manifest.split("\n").filter(Boolean).map((l) => l.split("  ")[1]).sort());
    expect(manifest).toContain(`${await sha256Hex(enc.encode(gh.repo.get("stats.json")!))}  stats.json`);
    expect(manifest).not.toContain("MANIFEST.sha256");
    expect(String(gh.releases[1].body)).toContain(await sha256Hex(enc.encode(manifest)));
    expect(JSON.parse(gh.repo.get("stats.json")!).counts).toMatchObject({ sentences: 2, cc0: 1, ccby: 1, recordings: 1, words: 1, dictionary: 2, parallel: 3, monolingual: 2 });
    expect(JSON.parse(gh.repo.get(".zenodo.json")!)).toMatchObject({ version: "1.5.0", publication_date: "2026-12-08" });
    const second = await prepareSnapshot(env, gh.fetcher, "minor", Date.UTC(2026, 11, 8));
    expect(second).toMatchObject({ ok: true, version: "1.5.0", updated: true });
    expect(gh.releases).toHaveLength(2);
    assertOnlyDrafts(gh);
    expect(gh.releaseCalls.map((c) => c.method)).toEqual(["POST", "PATCH"]);
  });
  it("yearly in 2027 is 2.0.0", async () => {
    const gh = github(cleanFiles());
    expect((await prepareSnapshot(env, gh.fetcher, "yearly", Date.UTC(2027, 0, 1))).version).toBe("2.0.0");
    assertOnlyDrafts(gh);
  });
  it("a failed check makes no commit and no release request", async () => {
    const f = cleanFiles(); f["community/verified-1-2.jsonl"] = row({ id: "community:1", english: "call +91 98765 43210" });
    const gh = github(f);
    const r = await prepareSnapshot(env, gh.fetcher, "minor", NOW);
    expect(r.ok).toBe(false);
    expect(r.problems[0].kind).toBe("contact");
    expect(gh.releaseCalls).toEqual([]);
    expect(gh.log.some((l) => l.startsWith("POST") || l.startsWith("PATCH"))).toBe(false);
  });
  it("reuses stored hashes, so a second run fetches only the files it must read", async () => {
    const gh = github(cleanFiles());
    await checkDataset(env, gh.fetcher);
    const first = gh.log.filter((l) => l.startsWith("GET git/blobs/")).length;
    gh.log.length = 0;
    await checkDataset(env, gh.fetcher);
    expect(gh.log.filter((l) => l.startsWith("GET git/blobs/")).length).toBeLessThan(first);
  });
});

describe("nightly trigger", () => {
  it("prepares the yearly draft on 1 January UTC only", async () => {
    const gh = github(cleanFiles());
    await runNightly(env, gh.fetcher, Date.UTC(2027, 0, 2, 3));
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM job_runs WHERE job = 'snapshot'").first<{ n: number }>())!.n).toBe(0);
    expect(gh.releaseCalls).toEqual([]);
    await runNightly(env, gh.fetcher, Date.UTC(2027, 0, 1, 3));
    const run = await env.DB.prepare("SELECT ok, detail FROM job_runs WHERE job = 'snapshot'").first<{ ok: number; detail: string }>();
    expect(run!.ok).toBe(1);
    expect(JSON.parse(run!.detail).version).toBe("2.0.0");
    expect(gh.releases.at(-1)).toMatchObject({ draft: true, tag_name: "v2.0.0" });
  });
});

describe("admin box", () => {
  const H = { "X-Admin": "1", Origin: "https://paite.lamkalabs.com" };
  async function signIn(email: string, n: string): Promise<string> {
    const token = "b".repeat(63) + n;
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(token)))].map((b) => b.toString(16).padStart(2, "0")).join("");
    await env.DB.prepare("INSERT INTO admin_links (token_hash, email, expires_at) VALUES (?1, ?2, ?3)").bind(hash, email, NOW + 60_000).run();
    const r = await call("/admin/api/password/set", { method: "POST", headers: H, body: JSON.stringify({ token, password: "correct horse" }) });
    return r.headers.get("Set-Cookie")!.split(";")[0];
  }
  it("is owner only; the owner can check and prepare a draft", async () => {
    const gh = github(cleanFiles());
    const deps = fakeDeps({ fetch: gh.fetcher });
    await env.DB.prepare("INSERT INTO admins (email, added_by, added_at) VALUES ('helper@example.org', 'owner@example.org', 1)").run();
    const helper = await signIn("helper@example.org", "2");
    for (const [p, m] of [["/admin/api/snapshot", "GET"], ["/admin/api/snapshot/check", "POST"], ["/admin/api/snapshot/prepare", "POST"]] as const) {
      expect((await call(p, { method: m, headers: { ...H, Cookie: helper } }, deps)).status).toBe(403);
    }
    expect(gh.releaseCalls).toEqual([]);
    const owner = await signIn("owner@example.org", "1");
    const state = await (await call("/admin/api/snapshot", { headers: { Cookie: owner } }, deps)).json() as { latest: { tag: string } };
    expect(state.latest.tag).toBe("v1.4.0");
    const check = await (await call("/admin/api/snapshot/check", { method: "POST", headers: { ...H, Cookie: owner } }, deps)).json() as { ok: boolean };
    expect(check.ok).toBe(true);
    const prep = await call("/admin/api/snapshot/prepare", { method: "POST", headers: { ...H, Cookie: owner } }, deps);
    expect(await prep.json()).toMatchObject({ ok: true, version: "1.5.0", draftUrl: "https://github.com/x/releases/tag/v1.5.0" });
    for (const c of gh.releaseCalls) expect(c.body?.draft).toBe(true);
    expect((await env.DB.prepare("SELECT ok FROM job_runs WHERE job = 'snapshot'").first<{ ok: number }>())!.ok).toBe(1);
  });
});

describe("/about and Zenodo", () => {
  const zen = (record: object, hits: string[] = []) => (async (input: RequestInfo) => { hits.push(typeof input === "string" ? input : input.url); return new Response(JSON.stringify(record)); }) as typeof fetch;
  it("shows the live version and DOI, and caches it for a day", async () => {
    const hits: string[] = [];
    const f = zen({ doi: "10.5281/zenodo.99", metadata: { version: "v1.5.0" }, links: { self: "a" } }, hits);
    expect(await zenodoLatest(f)).toEqual({ version: "v1.5.0", doi: "10.5281/zenodo.99" });
    expect(await zenodoLatest(f)).toEqual({ version: "v1.5.0", doi: "10.5281/zenodo.99" });
    expect(hits).toEqual(["https://zenodo.org/api/records/23349155"]);
    const html = renderAbout(false, null, await zenodoLatest(f));
    expect(html).toContain("now v1.5.0, DOI 10.5281/zenodo.99");
    expect(html).not.toContain("v1.2.0");
  });
  it("follows the latest-version link when the record points elsewhere", async () => {
    const f = (async (input: RequestInfo) => {
      const url = typeof input === "string" ? input : input.url;
      return new Response(JSON.stringify(url.endsWith("/23349155") ? { links: { self: url, latest: "https://zenodo.org/api/records/777" } } : { doi: "10.5281/zenodo.777", metadata: { version: "1.6.0" } }));
    }) as typeof fetch;
    expect(await zenodoLatest(f)).toEqual({ version: "1.6.0", doi: "10.5281/zenodo.777" });
  });
  it("falls back to the concept DOI with no version when Zenodo is down", async () => {
    const down = (async () => { throw new Error("down"); }) as typeof fetch;
    expect(await zenodoLatest(down)).toBeNull();
    const html = renderAbout(false, null, null);
    expect(html).toContain("doi.org/10.5281/zenodo.23349155");
    expect(html).not.toMatch(/now v\d/);
    const page = await call("/about", {}, fakeDeps({ fetch: down }));
    expect(page.status).toBe(200);
    expect(await page.text()).not.toMatch(/now v\d/);
  });
});
