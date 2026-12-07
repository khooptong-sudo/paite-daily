import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CODE_REPO, IA_WORKFLOW, crc32, installIaWorkflow, oralPackage, runSwh, zipStore } from "../src/archives";
import { TERMS } from "../src/consent";
import { runDigest } from "../src/digest";
import { logged } from "../src/export";
import { withdrawOral } from "../src/oral";
import { clearZenodoCache } from "../src/snapshot";
import { call, fakeDeps, NOW } from "./helpers";

const OWNER = "owner@example.org", HELPER = "helper@example.org";
const H = { "X-Admin": "1", Origin: "https://paite.lamkalabs.com" };
const DAY = 86_400_000;
const DATA_REPO = `https://github.com/${env.CORPUS_REPO}`;
const OLD_ARCHIVE_TERMS = "I agree this recording is kept in the archive only. It is not public.";
const saved = env.ALERT_EMAIL;
afterEach(() => { env.ALERT_EMAIL = saved; });
beforeEach(async () => { await clearZenodoCache(); });

async function signIn(email: string): Promise<string> {
  const token = "a".repeat(63) + (email === OWNER ? "1" : "2");
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  await env.DB.prepare("INSERT INTO admin_links (token_hash, email, expires_at) VALUES (?1, ?2, ?3)").bind(hash, email, NOW + 60_000).run();
  const r = await call("/admin/api/password/set", { method: "POST", headers: H, body: JSON.stringify({ token, password: "correct horse" }) });
  expect(r.status).toBe(200);
  return r.headers.get("Set-Cookie")!.split(";")[0];
}
const get = (path: string, cookie: string, fetcher?: typeof fetch) => call(path, { headers: { Cookie: cookie } }, fakeDeps(fetcher ? { fetch: fetcher } : {}));
const post = (path: string, cookie: string, body: unknown = {}, fetcher?: typeof fetch) => call(path, { method: "POST", headers: { ...H, Cookie: cookie }, body: JSON.stringify(body) }, fakeDeps(fetcher ? { fetch: fetcher } : {}));

// A recording straight into the tables, with the speaker's agreement (terms) and one audio part.
type Opt = { choice?: "open" | "wiki" | "archive"; status?: string; terms?: string; name?: string | null; show?: number; summary?: string | null; transcript?: string | null; withdrawn?: boolean };
async function rec(o: Opt = {}): Promise<number> {
  const choice = o.choice ?? "open";
  const r = await env.DB.prepare(
    `INSERT INTO oral_recordings (writer_id, interviewer, speaker_name, show_name, clan, village, birth_year, place, language, recorded_at, consent_choice, status, segments_expected, duration_ms, summary, transcript, created_at)
     VALUES (1, 'Ada Writer', ?1, ?2, 'Zou', 'Lamka', '1948', 'Churachandpur', 'pck', ?3, ?4, ?5, 1, 60000, ?6, ?7, ?3) RETURNING id`,
  ).bind(o.name === undefined ? "Pu Thang" : o.name, o.show ?? 1, NOW, choice, o.status ?? "accepted", o.summary ?? null, o.transcript ?? null).first<{ id: number }>();
  const id = r!.id;
  const terms = o.terms ?? { open: TERMS.oralOpen, wiki: TERMS.oralWiki, archive: TERMS.oralArchive }[choice];
  await env.DB.prepare("INSERT INTO consents (kind, item_id, who, who_name, licence, terms, method, evidence, at, withdrawn_at) VALUES ('oral_recording', ?1, 'writer:1', ?2, 'x', ?3, 'checkbox', 'e', ?4, ?5)").bind(String(id), o.name ?? null, terms, NOW, o.withdrawn ? NOW : null).run();
  await env.AUDIO.put(`oral/${id}/1.webm`, new Uint8Array(40).fill(id), { httpMetadata: { contentType: "audio/webm" } });
  await env.DB.prepare("INSERT INTO oral_segments (recording_id, n, r2_key, mime, bytes, duration_ms, sha256, created_at) VALUES (?1, 1, ?2, 'audio/webm', 40, 60000, ?3, ?4)").bind(id, `oral/${id}/1.webm`, "ab".repeat(32), NOW).run();
  return id;
}
const item = (id: number) => `PAITE${String(id).padStart(4, "0")}`;

// ---------------------------------------------------------------------------------------------------- Software Heritage
function fakeWeb(opts: { swhFail?: boolean; tags?: string[]; iaItem?: object | null } = {}) {
  const posts: string[] = [];
  let n = 100;
  const releases = (opts.tags ?? ["v1.4.0"]).map((t, i) => ({ id: i + 1, tag_name: t, draft: false, html_url: `https://github.com/x/releases/tag/${t}`, published_at: "2026-11-23T00:00:00Z" }));
  const fetcher = (async (input: RequestInfo, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.url;
    if (url.startsWith("https://archive.softwareheritage.org/")) {
      if (opts.swhFail) return new Response("no", { status: 500 });
      if (init?.method === "POST") { posts.push(decodeURIComponent(url.replace(/^.*\/git\/url\//, "").replace(/\/$/, ""))); return Response.json({ id: ++n, save_request_status: "accepted", save_task_status: "scheduled", visit_date: null }); }
      return Response.json([{ id: 101, save_request_status: "accepted", save_task_status: "succeeded", visit_date: "2027-01-16T01:00:00Z" }, { id: 102, save_request_status: "accepted", save_task_status: "succeeded", visit_date: "2027-01-16T02:00:00Z" }]);
    }
    if (url.startsWith("https://archive.org/metadata/")) return Response.json(opts.iaItem ?? {});
    if (url.includes("/releases")) return Response.json(releases);
    if (url.includes("zenodo.org")) return new Response("no", { status: 500 });
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  return { fetcher, posts };
}

describe("Software Heritage", () => {
  it("asks for both repos once, not again the same day or without news, again after a new release, and again after 30 days", async () => {
    const web = fakeWeb();
    expect(await runSwh(env, web.fetcher, NOW)).toEqual({ requested: [DATA_REPO, CODE_REPO] });
    expect(web.posts).toEqual([DATA_REPO, CODE_REPO]);
    expect(await runSwh(env, web.fetcher, NOW + 3_600_000)).toBeNull(); // same day
    expect(await runSwh(env, web.fetcher, NOW + 2 * DAY)).toBeNull(); // no new release, under 30 days
    expect(web.posts).toHaveLength(2);
    // the status of the first requests was looked up and kept
    expect((await env.DB.prepare("SELECT status FROM archive_deposits WHERE archive = 'swh' ORDER BY id").all<{ status: string }>()).results.map((r) => r.status)).toEqual(["succeeded", "succeeded"]);
    const news = fakeWeb({ tags: ["v1.4.0", "v1.5.0"] });
    expect(await runSwh(env, news.fetcher, NOW + 3 * DAY)).toEqual({ requested: [DATA_REPO] }); // new published release: dataset only
    expect(await runSwh(env, news.fetcher, NOW + 3 * DAY + 3_600_000)).toBeNull();
    expect(await runSwh(env, news.fetcher, NOW + 40 * DAY)).toEqual({ requested: [DATA_REPO, CODE_REPO] });
  });

  it("logs a failure and does not crash the caller; the other repo is still tried", async () => {
    await logged(env, "swh", () => runSwh(env, fakeWeb({ swhFail: true }).fetcher, NOW));
    expect(await env.DB.prepare("SELECT ok, detail FROM job_runs WHERE job = 'swh'").first()).toMatchObject({ ok: 0 });
    expect((await env.DB.prepare("SELECT detail FROM job_runs WHERE job = 'swh'").first<{ detail: string }>())!.detail).toContain("SWH save");
    expect(await env.DB.prepare("SELECT count(*) AS n FROM archive_deposits").first()).toEqual({ n: 0 });
  });
});

// ---------------------------------------------------------------------------------------------------- the package
describe("oral package", () => {
  it("holds accepted open and archive recordings with the new words; leaves out the rest and what is deposited", async () => {
    const open = await rec({ choice: "open", summary: 'Said "hi", then\nleft. Call ada@example.org or +91 98765 43210', transcript: JSON.stringify([{ n: 1, text: "Hello ada@example.org call 98765 43210" }]) });
    const arch = await rec({ choice: "archive", name: "Pu Hidden", show: 0 });
    await rec({ choice: "wiki" });
    await rec({ choice: "open", status: "pending" });
    await rec({ choice: "open", status: "rejected" });
    await rec({ choice: "open", status: "withdrawn", withdrawn: true });
    await rec({ choice: "archive", terms: OLD_ARCHIVE_TERMS }); // agreed to the old words: must be asked again
    const done = await rec({ choice: "open" });
    await env.DB.prepare("INSERT INTO oral_deposits (recording_id, archive, deposited_at, archive_item) VALUES (?1, 'paradisec', ?2, 'X')").bind(done, NOW).run();
    const p = await oralPackage(env);
    expect(p.count).toBe(2);
    expect(Object.keys(p.files).sort()).toEqual(["collection.txt", "files.txt", "metadata.csv", `transcripts/XX1-${item(open)}-transcript.txt`]);
    const csv = p.files["metadata.csv"];
    expect(csv.split("\r\n")[0]).toBe("Item Identifier,Item Title,Item Description,Content Language,Subject Language,Country/Countries,Origination Date,Region,Original media,Data Categories,Data Type,Discourse Type,Dialect,Language as given," + Array(6).fill("Role,First name,Last name").join(","));
    expect(csv).toContain(`${item(open)},`);
    expect(csv).toContain(`${item(arch)},`);
    expect(csv).not.toContain(item(done));
    expect(csv).toContain('"Said ""hi"", then\nleft. Call [email hidden] or [number hidden] Recorded in Lamka."'); // commas, quotes and newlines escaped
    expect(csv).toContain(",pck,pck,IN,2027-01-15,,Digital audio,primary text,Sound,narrative,,Paite,speaker,Pu Thang,,interviewer,Ada Writer,,");
    expect(csv).toContain(",speaker,Anonymous,,interviewer,");
    const col = p.files["collection.txt"];
    expect(col).toContain("Collection ID: XX1");
    expect(col).toContain(`${item(open)}  Open (CC-BY-4.0)`);
    expect(col).toContain(`${item(arch)}  Closed: archive only, not for public playback`);
    expect(col).toContain("XX1 is a stand-in");
    expect(csv).not.toContain("Pu Hidden");
        expect(p.files["files.txt"]).toContain(`${"ab".repeat(32)}  40  XX1-${item(open)}-1.webm`);
    for (const [name, text] of Object.entries(p.files)) {
      expect(text, name).not.toMatch(/@(?!lamkalabs)|98765|1948|Zou/);
    }
    expect(p.files[`transcripts/XX1-${item(open)}-transcript.txt`]).toContain("[part 1] Hello [email hidden] call");
  });

  it("uses the collection ID in file names and writes the 32-column template", async () => {
    const id = await rec({ transcript: JSON.stringify([{ n: 1, text: "Hi" }]) });
    const p = await oralPackage(env, "TK1");
    const [head, row] = p.files["metadata.csv"].split("\r\n");
    expect(head.split(",")).toHaveLength(32);
    expect(row).toContain(",Sound,narrative,");
    expect(row).toContain("primary text");
    expect(row).toContain("speaker,Pu Thang");
    expect(p.files["files.txt"]).toContain(`TK1-${item(id)}-1.webm`);
    expect(p.files["collection.txt"]).toContain("Collection ID: TK1");
    expect(p.files["collection.txt"]).not.toContain("stand-in");
    expect(Object.keys(p.files)).toContain(`transcripts/TK1-${item(id)}-transcript.txt`);
    const owner = await signIn(OWNER);
    expect((await get("/admin/api/archive/package?collection=tk-1", owner)).status).toBe(400);
    expect((await get("/admin/api/archive/package?collection=TK1", owner)).headers.get("content-disposition")).toContain("paradisec-TK1.zip");
  });

  it("is a readable zip", async () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
    const z = zipStore({ "a.csv": "x,y\r\n", "transcripts/é.txt": "tëxt" });
    const dv = new DataView(z.buffer, z.byteOffset, z.byteLength);
    expect(dv.getUint16(z.length - 22 + 10, true)).toBe(2);
    let p = 0; const got: Record<string, string> = {}; const dec = new TextDecoder();
    while (dv.getUint32(p, true) === 0x04034b50) {
      const size = dv.getUint32(p + 18, true), nl = dv.getUint16(p + 26, true), data = z.slice(p + 30 + nl, p + 30 + nl + size);
      expect(crc32(data)).toBe(dv.getUint32(p + 14, true));
      got[dec.decode(z.slice(p + 30, p + 30 + nl))] = dec.decode(data);
      p += 30 + nl + size;
    }
    expect(got).toEqual({ "a.csv": "x,y\r\n", "transcripts/é.txt": "tëxt" });
  });
});

// ---------------------------------------------------------------------------------------------------- /admin
describe("archive box in /admin", () => {
  it("is owner only: an added admin gets 403 on every archive route", async () => {
    await env.DB.prepare("INSERT INTO admins (email, added_by, added_at) VALUES (?1, ?2, ?3)").bind(HELPER, OWNER, NOW).run();
    const helper = await signIn(HELPER), owner = await signIn(OWNER);
    const id = await rec();
    expect((await get("/admin/api/archive", helper)).status).toBe(403);
    expect((await get("/admin/api/archive/package", helper)).status).toBe(403);
    expect((await get(`/admin/api/archive/audio/oral/${id}/1.webm`, helper)).status).toBe(403);
    expect((await post("/admin/api/archive/workflow", helper)).status).toBe(403);
    expect((await post("/admin/api/archive/deposit", helper, { id, item: "X" })).status).toBe(403);
    expect((await post("/admin/api/archive/takedown", helper, { id })).status).toBe(403);
    expect((await get("/admin/api/snapshot", helper)).status).toBe(403);
    expect((await get("/admin/api/archive", owner)).status).toBe(200);
  });

  it("downloads audio only for an eligible recording, with the package as a zip", async () => {
    const owner = await signIn(OWNER);
    const ok = await rec({ choice: "archive" }), wiki = await rec({ choice: "wiki" }), old = await rec({ choice: "archive", terms: OLD_ARCHIVE_TERMS }), pend = await rec({ status: "pending" });
    const a = await get(`/admin/api/archive/audio/oral/${ok}/1.webm`, owner);
    expect(a.status).toBe(200);
    expect(a.headers.get("content-disposition")).toContain(`XX1-${item(ok)}-1.webm`);
    expect((await a.arrayBuffer()).byteLength).toBe(40);
    for (const id of [wiki, old, pend]) expect((await get(`/admin/api/archive/audio/oral/${id}/1.webm`, owner)).status).toBe(404);
    expect((await get("/admin/api/archive/audio/oral/999/1.webm", owner)).status).toBe(404);
    expect((await get("/admin/api/archive/audio/..%2Fsecret", owner)).status).not.toBe(200);
    const z = await get("/admin/api/archive/package", owner);
    expect(z.headers.get("content-type")).toBe("application/zip");
    expect(new Uint8Array(await z.arrayBuffer()).slice(0, 4)).toEqual(new Uint8Array([0x50, 0x4b, 3, 4]));
    const state = await (await get("/admin/api/archive", owner)).json<{ eligible: { id: number }[] }>();
    expect(state.eligible.map((e) => e.id)).toEqual([ok]);
  });

  it("marking deposited removes it from the package; a later withdrawal lists a takedown, mails the owner, until Done", async () => {
    const owner = await signIn(OWNER);
    const id = await rec({ choice: "open" }), wiki = await rec({ choice: "wiki" });
    expect((await post("/admin/api/archive/deposit", owner, { id: wiki, item: "X" })).status).toBe(409);
    expect((await post("/admin/api/archive/deposit", owner, { id, item: "" })).status).toBe(400);
    expect((await post("/admin/api/archive/deposit", owner, { id, item: "NT1-001" })).status).toBe(200);
    expect((await post("/admin/api/archive/deposit", owner, { id, item: "NT1-001" })).status).toBe(409);
    expect((await oralPackage(env)).count).toBe(0);
    expect(await env.DB.prepare("SELECT archive_item, takedown_needed_at FROM oral_deposits WHERE recording_id = ?1").bind(id).first()).toEqual({ archive_item: "NT1-001", takedown_needed_at: null });
    expect((await (await get("/admin/api/archive", owner)).json<{ takedowns: unknown[]; deposited: number }>())).toMatchObject({ takedowns: [], deposited: 1 });

    const sent: { to: string; subject: string; text: string }[] = [];
    env.ALERT_EMAIL = { send: async (m: { to: string; subject: string; text: string }) => { sent.push(m); return {}; } } as unknown as SendEmail;
    expect(await runDigest(env)).toBeNull(); // nothing waiting yet

    expect(await withdrawOral(env, id, "x@example.org", "family asked", NOW + 1000)).toBe(true);
    const state = await (await get("/admin/api/archive", owner)).json<{ takedowns: { id: number; item: string; neededAt: number }[] }>();
    expect(state.takedowns).toEqual([{ id, item: "NT1-001", neededAt: NOW + 1000 }]);
    expect(await runDigest(env)).toMatchObject({ sent: 1 });
    expect(sent.map((m) => m.to)).toEqual([OWNER]);
    expect(sent[0].text).toContain("PARADISEC");

    expect((await post("/admin/api/archive/takedown", owner, { id })).status).toBe(200);
    expect((await post("/admin/api/archive/takedown", owner, { id })).status).toBe(404);
    expect((await (await get("/admin/api/archive", owner)).json<{ takedowns: unknown[] }>()).takedowns).toEqual([]);
    expect(await runDigest(env)).toBeNull();
  });

  it("a withdrawal of a recording that was never deposited asks for nothing", async () => {
    const id = await rec();
    await withdrawOral(env, id, "x@example.org", "r", NOW);
    expect(await env.DB.prepare("SELECT count(*) AS n FROM oral_deposits").first()).toEqual({ n: 0 });
  });
});

// ---------------------------------------------------------------------------------------------------- Internet Archive
describe("Internet Archive", () => {
  it("shows the link when the metadata API knows the item, and 'not there yet' otherwise", async () => {
    const owner = await signIn(OWNER);
    const yes = await (await get("/admin/api/snapshot", owner, fakeWeb({ iaItem: { metadata: { identifier: "paite-open-language-data-v1.4.0" } } }).fetcher)).json<{ ia: { id: string; url: string } | null }>();
    expect(yes.ia).toEqual({ id: "paite-open-language-data-v1.4.0", url: "https://archive.org/details/paite-open-language-data-v1.4.0" });
    await clearZenodoCache();
    const no = await (await get("/admin/api/snapshot", owner, fakeWeb({ iaItem: null }).fetcher)).json<{ ia: unknown }>();
    expect(no.ia).toBeNull();
  });

  it("the workflow runs on published releases and skips without the secrets", () => {
    expect(IA_WORKFLOW).not.toContain("\t");
    expect(IA_WORKFLOW).toMatch(/^name: .+\non:\n  release:\n    types: \[published\]\njobs:\n  \w+:\n    runs-on: ubuntu-latest\n    steps:\n/m);
    for (const l of IA_WORKFLOW.split("\n")) expect((l.length - l.trimStart().length) % 2, l).toBe(0);
    expect(IA_WORKFLOW).toContain("ref: ${{ github.event.release.tag_name }}");
    expect(IA_WORKFLOW).toContain("${{ secrets.IA_ACCESS_KEY }}");
    expect(IA_WORKFLOW).toContain("${{ secrets.IA_SECRET_KEY }}");
    const guard = IA_WORKFLOW.indexOf('[ -z "$IA_ACCESS_KEY" ]'), exit = IA_WORKFLOW.indexOf("exit 0"), upload = IA_WORKFLOW.indexOf("ia upload");
    expect(guard).toBeGreaterThan(0);
    expect(guard).toBeLessThan(exit);
    expect(exit).toBeLessThan(IA_WORKFLOW.indexOf("pip install internetarchive"));
    expect(IA_WORKFLOW.indexOf("pip install internetarchive")).toBeLessThan(upload);
    expect(IA_WORKFLOW).toContain('ID="paite-open-language-data-v${VERSION}"');
    for (const m of ["title:", "creator:", "date:", "licenseurl:", "description:", "collection:opensource_media", "mediatype:data", "subject:Paite;Tibeto-Burman;language data"]) expect(IA_WORKFLOW, m).toContain(m);
    expect(IA_WORKFLOW).toContain("MANIFEST.sha256");
  });

  it("commits the workflow when GitHub allows it, and hands back the YAML and a link when it refuses", async () => {
    const calls: string[] = [];
    const allow = (async (input: RequestInfo, init?: RequestInit) => { const u = typeof input === "string" ? input : input.url; calls.push(`${init?.method ?? "GET"} ${u}`); return init?.method === "PUT" ? Response.json({}) : new Response("none", { status: 404 }); }) as unknown as typeof fetch;
    expect(await installIaWorkflow(env, allow)).toEqual({ ok: true });
    expect(calls[1]).toMatch(/^PUT .*\.github\/workflows\/internet-archive\.yml$/);
    const refuse = (async (_i: RequestInfo, init?: RequestInit) => (init?.method === "PUT" ? new Response("no workflow scope", { status: 403 }) : new Response("none", { status: 404 }))) as unknown as typeof fetch;
    const r = await installIaWorkflow(env, refuse);
    expect(r).toEqual({ ok: false, yaml: IA_WORKFLOW, url: `https://github.com/${env.CORPUS_REPO}/new/master?filename=.github/workflows/internet-archive.yml` });
    const owner = await signIn(OWNER);
    expect(await (await post("/admin/api/archive/workflow", owner, {}, refuse)).json()).toMatchObject({ ok: false });
  });
});
