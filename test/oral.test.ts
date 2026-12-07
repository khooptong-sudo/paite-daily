import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeDeps, call, NOW } from "./helpers";
import { exportOral, oralChunks } from "../src/oral";
import { runNightly } from "../src/export";
import { runOffsite } from "../src/offsite";
import { TERMS } from "../src/consent";
import * as core from "../public/record/oralcore.js";
import { CHOICES, PROMPTS } from "../public/record/prompts.js";
import promptsSrc from "../public/record/prompts.js?raw";

const PW = "correct horse battery";
const REV = "rev@example.org", OWNER = "owner@example.org";
const saved = env.ALERT_EMAIL;
beforeEach(() => { env.ALERT_EMAIL = { send: async () => ({}) } as unknown as SendEmail; });
afterEach(() => { env.ALERT_EMAIL = saved; });
const rev = (email = REV) => fakeDeps({ verifyReviewer: async () => email });

async function writer(email = "ada@example.org", name = "Ada Writer") {
  const r = await call("/write/api/signup", { method: "POST", headers: { "CF-Connecting-IP": "1.1.1." + Math.floor(Math.random() * 200) }, body: JSON.stringify({ email, name, password: PW, turnstileToken: "t" }) });
  return (r.headers.get("Set-Cookie") ?? "").split(";")[0];
}
const wpost = (cookie: string, path: string, body: unknown) => call("/write/api/" + path, { method: "POST", headers: { Cookie: cookie }, body: JSON.stringify(body) });
const hex = async (b: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", b))].map((x) => x.toString(16).padStart(2, "0")).join("");
const bytes = (n: number, v = 7) => new Uint8Array(n).fill(v);
async function seg(cookie: string, id: number, n: number, body = bytes(500, n), o: { sha?: string; ms?: number; type?: string } = {}) {
  return call(`/write/api/oral/${id}/seg/${n}`, { method: "PUT", body, headers: { Cookie: cookie, "content-type": o.type ?? "audio/webm", "X-Sha256": o.sha ?? (await hex(body)), "X-Duration": String(o.ms ?? 60_000) } });
}
const FORM = { speakerName: "Pu Thang", clan: "Zou", village: "Lamka", birthYear: "1948", place: "Churachandpur", language: "pck", consent: "open", showName: true, agree: true };
async function create(cookie: string, o: Record<string, unknown> = {}) {
  const r = await wpost(cookie, "oral", { ...FORM, ...o });
  expect(r.status).toBe(200);
  return (await r.json<{ id: number }>()).id;
}
const MARKS = [{ ms: 0, label: "Consent" }, { ms: 750_000, label: "How the village began" }, { ms: 70_000, label: "Grandparents" }];
async function pending(cookie: string, o: Record<string, unknown> = {}, count = 2) {
  const id = await create(cookie, o);
  for (let n = 1; n <= count; n++) expect((await seg(cookie, id, n)).status).toBe(200);
  expect((await wpost(cookie, `oral/${id}/done`, { segments: count, durationMs: 120_000, marks: MARKS })).status).toBe(200);
  return id;
}
const status = async (id: number) => (await env.DB.prepare("SELECT status FROM oral_recordings WHERE id = ?1").bind(id).first<{ status: string }>())!.status;
const decide = (id: number, decision: string, email = REV) => call("/review/api/oral/decide", { method: "POST", body: JSON.stringify({ id, decision }) }, rev(email));
const sources = async () => (await env.WIKI.prepare("SELECT * FROM kb_sources").all<Record<string, unknown>>()).results;

describe("oral upload", () => {
  it("takes parts out of order and repeated, and is pending only when every part is in", async () => {
    const c = await writer();
    const id = await create(c);
    expect(await status(id)).toBe("uploading");
    expect((await seg(c, id, 2)).status).toBe(200);
    const again = await seg(c, id, 2);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ ok: true, n: 2, sha256: await hex(bytes(500, 2)) });
    expect((await wpost(c, `oral/${id}/done`, { segments: 3, durationMs: 150_000, marks: MARKS })).status).toBe(200);
    expect(await status(id)).toBe("uploading"); // closed, but parts 1 and 3 are missing
    expect((await seg(c, id, 3)).status).toBe(200);
    expect(await status(id)).toBe("uploading");
    const last = await seg(c, id, 1);
    expect(await last.json()).toMatchObject({ status: "pending" });
    expect(await status(id)).toBe("pending");
    const row = await env.DB.prepare("SELECT segments_expected, duration_ms, marks FROM oral_recordings WHERE id = ?1").bind(id).first<{ segments_expected: number; duration_ms: number; marks: string }>();
    expect(row).toMatchObject({ segments_expected: 3, duration_ms: 150_000 });
    expect(JSON.parse(row!.marks).map((m: { ms: number }) => m.ms)).toEqual([0, 70_000, 750_000]);
    const stored = await env.AUDIO.get(`oral/${id}/1.webm`);
    expect(stored).not.toBeNull();
  });

  it("refuses a wrong hash, a different part under a used number, an oversized part, a bad type and an unsent consent tick", async () => {
    const c = await writer();
    const id = await create(c);
    expect((await seg(c, id, 1, bytes(500), { sha: "0".repeat(64) })).status).toBe(400);
    expect((await seg(c, id, 1, bytes(500), { type: "video/mp4" })).status).toBe(400);
    expect((await seg(c, id, 1, new Uint8Array(10 * 1024 * 1024 + 1))).status).toBe(413);
    expect(await env.DB.prepare("SELECT count(*) AS n FROM oral_segments").first()).toEqual({ n: 0 });
    expect((await seg(c, id, 1)).status).toBe(200);
    expect((await seg(c, id, 1, bytes(500, 9))).status).toBe(409); // the original is never changed
    expect((await wpost(c, "oral", { ...FORM, agree: false })).status).toBe(400);
    expect((await wpost(c, "oral", { ...FORM, consent: "everyone" })).status).toBe(400);
    expect((await call("/write/api/oral", { method: "POST", body: JSON.stringify(FORM) })).status).toBe(401);
  });

  it("keeps one writer's recording from another writer", async () => {
    const a = await writer("ada@example.org", "Ada Writer"), b = await writer("bo@example.org", "Bo Writer");
    const id = await create(a);
    expect((await seg(b, id, 1)).status).toBe(404);
    expect((await wpost(b, `oral/${id}/done`, { segments: 1, durationMs: 1000, marks: [] })).status).toBe(404);
    expect((await wpost(b, `oral/${id}/withdraw`, {})).status).toBe(404);
    expect((await (await call("/write/api/oral", { headers: { Cookie: b } })).json<{ items: unknown[] }>()).items).toEqual([]);
    expect((await (await call("/write/api/oral", { headers: { Cookie: a } })).json<{ items: { id: number }[] }>()).items[0].id).toBe(id);
  });

  it("limits recordings sending at once", async () => {
    const c = await writer();
    for (let i = 0; i < 3; i++) await create(c);
    expect((await wpost(c, "oral", FORM)).status).toBe(429);
  });
});

describe("oral consent and withdrawal", () => {
  it("writes one consent row per recording with the licence of the elder's choice", async () => {
    const c = await writer();
    const rows = async (id: number) => (await env.DB.prepare("SELECT kind, licence, terms, method, evidence, who_name, withdrawn_at FROM consents WHERE kind = 'oral_recording' AND item_id = ?1").bind(String(id)).all<Record<string, unknown>>()).results;
    const open = await create(c, { consent: "open" }), wiki = await create(c, { consent: "wiki" }), arch = await create(c, { consent: "archive" });
    expect(await rows(open)).toMatchObject([{ licence: "CC-BY-4.0", terms: TERMS.oralOpen, method: "checkbox", who_name: "Pu Thang", withdrawn_at: null }]);
    expect((await rows(open))[0].evidence).toContain("0:00");
    expect(await rows(wiki)).toMatchObject([{ licence: "permission:listen-on-paite-wiki", terms: TERMS.oralWiki }]);
    expect(await rows(arch)).toMatchObject([{ licence: "permission:archive-only", terms: TERMS.oralArchive }]);
  });

  it("withdrawing hides it, marks the consent withdrawn, unpublishes the wiki source and keeps the audio", async () => {
    const c = await writer();
    const id = await pending(c);
    expect((await decide(id, "accept")).status).toBe(200);
    const sid = (await env.DB.prepare("SELECT wiki_source_id AS s FROM oral_recordings WHERE id = ?1").bind(id).first<{ s: number }>())!.s;
    expect((await call(`/oral/${id}`)).status).toBe(200);
    expect((await wpost(c, `oral/${id}/withdraw`, { reason: "family asked" })).status).toBe(200);
    expect(await status(id)).toBe("withdrawn");
    expect(await env.DB.prepare("SELECT withdrawn_at, withdrawn_reason FROM consents WHERE kind = 'oral_recording'").first()).toMatchObject({ withdrawn_at: NOW, withdrawn_reason: "family asked" });
    expect(await env.WIKI.prepare("SELECT status FROM kb_sources WHERE id = ?1").bind(sid).first()).toEqual({ status: "withdrawn" });
    expect(await env.WIKI.prepare("SELECT count(*) AS n FROM kb_chunks WHERE source_id = ?1").bind(sid).first()).toEqual({ n: 0 });
    expect((await call(`/oral/${id}`)).status).toBe(404);
    expect((await call(`/audio/oral/${id}/1`)).status).toBe(404);
    expect(await env.AUDIO.get(`oral/${id}/1.webm`)).not.toBeNull();
    expect((await wpost(c, `oral/${id}/withdraw`, {})).status).toBe(409);
  });

  it("lets only the owner withdraw from the reviewer side", async () => {
    const c = await writer();
    const id = await pending(c);
    const w = (email: string) => call("/review/api/oral/withdraw", { method: "POST", body: JSON.stringify({ id }) }, rev(email));
    expect((await w(REV)).status).toBe(403);
    expect((await w(OWNER)).status).toBe(200);
    expect(await status(id)).toBe("withdrawn");
  });
});

describe("oral review and the wiki", () => {
  it("lists pending recordings with parts and marks, and streams a part to a reviewer only", async () => {
    const c = await writer();
    const id = await pending(c);
    expect((await call("/review/api/oral")).status).toBe(401);
    const j = await (await call("/review/api/oral", {}, rev())).json<{ items: { id: number; segments: unknown[]; marks: { ms: number }[]; choice: string }[] }>();
    expect(j.items).toHaveLength(1);
    expect(j.items[0]).toMatchObject({ id, choice: "open" });
    expect(j.items[0].segments).toHaveLength(2);
    expect((await call(`/review/api/oral/audio?id=${id}&n=1`, {}, rev())).status).toBe(200);
    expect((await call(`/audio/oral/${id}/1`)).status).toBe(404); // not public until accepted
  });

  it("accepting an open recording makes an exportable open source with time-locator chunks", async () => {
    const c = await writer();
    const id = await pending(c);
    await call("/review/api/oral/edit", { method: "POST", body: JSON.stringify({ id, summary: "Pu Thang tells how Lamka began.", transcript: [{ n: 1, text: "Lamka a kipatna thu." }, { n: 2, text: "A zawk thu." }] }) }, rev());
    expect((await decide(id, "accept")).status).toBe(200);
    const [s] = await sources();
    expect(s).toMatchObject({ kind: "other", media: "audio", rights: "open", exportable: 1, status: "approved", url: `/oral/${id}`, author: "Pu Thang", title: "Pu Thang, Lamka: oral history, 2027" });
    const chunks = (await env.WIKI.prepare("SELECT locator, text FROM kb_chunks WHERE source_id = ?1 ORDER BY ordinal").bind(s.id).all<{ locator: string | null; text: string }>()).results;
    expect(chunks.map((x) => x.locator)).toEqual([null, "1:10", "12:30"]);
    expect(chunks[0].text).toBe("Pu Thang tells how Lamka began.");
    expect(chunks[1].text).toBe("Grandparents\nLamka a kipatna thu.\nA zawk thu."); // both parts start before the first real mark
    expect(chunks[2].text).toBe("How the village began");
    const hit = await env.WIKI.prepare("SELECT count(*) AS n FROM kb_chunks_fts WHERE kb_chunks_fts MATCH 'kipatna'").first<{ n: number }>();
    expect(hit!.n).toBe(1);
  });

  it("a wiki-only choice is 'permission' and not exportable; archive and rejected make no source", async () => {
    const c = await writer();
    const wiki = await pending(c, { consent: "wiki" });
    const arch = await pending(c, { consent: "archive" }, 1);
    const rej = await pending(c, { consent: "open" }, 1);
    await decide(wiki, "accept"); await decide(arch, "accept"); await decide(rej, "reject");
    const all = await sources();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ rights: "permission", exportable: 0, media: "audio" });
    expect(await status(arch)).toBe("accepted");
    expect(await status(rej)).toBe("rejected");
  });

  it("does not let a reviewer accept their own recording, but the owner may; undo returns it and unpublishes", async () => {
    const mine = await writer(REV, "Rev One");
    const id = await pending(mine);
    const r = await decide(id, "accept");
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ error: "own_submission" });
    expect((await call("/review/api/oral", {}, rev())).status).toBe(200);
    expect((await (await call("/review/api/oral", {}, rev())).json<{ items: unknown[] }>()).items).toHaveLength(0);
    expect((await decide(id, "accept", OWNER)).status).toBe(200);
    expect(await sources()).toHaveLength(1);
    expect((await call("/review/api/oral/undo", { method: "POST", body: JSON.stringify({ id }) }, rev("rev@example.org"))).status).toBe(404); // not their review
    expect((await call("/review/api/oral/undo", { method: "POST", body: JSON.stringify({ id }) }, rev(OWNER))).status).toBe(200);
    expect(await status(id)).toBe("pending");
    expect((await sources())[0].status).toBe("withdrawn");
  });

  it("builds chunks for a recording with no summary, marks or transcript", () => {
    const rec = { id: 5, speaker_name: null, show_name: 0, village: null, recorded_at: Date.UTC(2027, 0, 1), marks: "[]", summary: null, transcript: null } as never;
    expect(oralChunks(rec, [60000])).toEqual([{ locator: null, text: "A Paite elder: oral history, 2027" }]);
  });
});

describe("public page and audio", () => {
  let n = 0;
  async function accepted(o: Record<string, unknown> = {}) {
    const c = await writer(`w${++n}@example.org`, `Writer ${n}`);
    const id = await pending(c, o);
    expect((await decide(id, "accept")).status).toBe(200);
    return { c, id };
  }
  it("404s for pending, rejected, withdrawn and archive recordings", async () => {
    const c = await writer("p@example.org", "Pat Writer");
    const p = await pending(c), r = await pending(c, {}, 1), a = await accepted({ consent: "archive" }), w = await accepted();
    await decide(r, "reject");
    await wpost(w.c, `oral/${w.id}/withdraw`, {});
    for (const id of [p, r, a.id, w.id]) { expect((await call(`/oral/${id}`)).status).toBe(404); expect((await call(`/audio/oral/${id}/1`)).status).toBe(404); }
    expect((await call("/oral/abc")).status).toBe(404);
  });
  it("shows an accepted recording and plays its parts, with ranges", async () => {
    const { id } = await accepted();
    const res = await call(`/oral/${id}`);
    expect(res.status).toBe(200);
    const page = await res.text();
    expect(page).toContain("Pu Thang");
    expect(page).toContain('href="#t=750"');
    expect(page).toContain(`/audio/oral/${id}/2`);
    expect(page).toContain("CC BY 4.0");
    expect(page).toContain("Cite this recording");
    const a = await call(`/audio/oral/${id}/1`);
    expect(a.status).toBe(200);
    expect(a.headers.get("content-type")).toBe("audio/webm");
    expect(a.headers.get("cache-control")).toBe("public, max-age=3600");
    expect((await a.arrayBuffer()).byteLength).toBe(500);
    const part = await call(`/audio/oral/${id}/1`, { headers: { Range: "bytes=10-19" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 10-19/500");
    expect((await part.arrayBuffer()).byteLength).toBe(10);
    expect((await call(`/audio/oral/${id}/9`)).status).toBe(404);
  });
  it("hides the elder's name, clan and birth year when show_name is off", async () => {
    const { id } = await accepted({ showName: false });
    const page = await (await call(`/oral/${id}`)).text();
    expect(page).not.toContain("Pu Thang");
    expect(page).not.toContain("Zou");
    expect(page).not.toContain("1948");
    expect(page).toContain("A Paite elder from Lamka");
    const [s] = await sources();
    expect(s.author).toBeNull();
    expect(String(s.title)).not.toContain("Pu Thang");
  });
  it("links a time mark on the wiki source page to the recording at that second", async () => {
    env.WIKI_PUBLIC = "1";
    try {
      const { id } = await accepted();
      const sid = (await sources())[0].id as number;
      const page = await (await call(`/wiki/source/PW-S-${String(sid).padStart(6, "0")}?p=${(await env.WIKI.prepare("SELECT id FROM kb_chunks WHERE locator = '12:30'").first<{ id: number }>())!.id}`)).text();
      expect(page).toContain(`<a href="/oral/${id}#t=750">12:30</a>`);
    } finally { env.WIKI_PUBLIC = ""; }
  });
});

describe("dataset export and backup", () => {
  function github() {
    const files = new Map<string, { content: string; sha: string }>();
    const fetcher = (async (input: RequestInfo, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.url;
      const path = decodeURIComponent(url.split("/contents/")[1]?.split("?")[0] ?? "");
      const method = init?.method ?? "GET";
      if (!url.includes("api.github.com")) return new Response("{}", { status: 404 });
      const cur = files.get(path);
      if (method === "GET") return cur ? Response.json(cur) : new Response("no", { status: 404 });
      files.set(path, { content: JSON.parse(init!.body as string).content, sha: "s" + files.size });
      return new Response("{}", { status: 201 });
    }) as typeof fetch;
    return { files, fetcher };
  }
  const text = (b64: string) => new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
  it("exports only accepted open recordings, with no audio bytes", async () => {
    const c = await writer();
    const open = await pending(c), wiki = await pending(c, { consent: "wiki" }), arch = await pending(c, { consent: "archive" }), wait = await pending(c, {}, 1);
    for (const id of [open, wiki, arch]) await decide(id, "accept");
    const gh = github();
    expect(await exportOral(env, gh.fetcher)).toEqual({ recordings: 1 });
    expect([...gh.files.keys()]).toEqual(["oral/recordings.jsonl"]);
    const out = text(gh.files.get("oral/recordings.jsonl")!.content);
    const line = JSON.parse(out.trim());
    expect(line).toMatchObject({ id: `oral:${open}`, speaker: "Pu Thang", licence: "CC-BY-4.0", segments: [{ n: 1, audio: `https://paite.lamkalabs.com/audio/oral/${open}/1` }, { n: 2 }] });
    expect(line.marks).toHaveLength(3);
    expect(out).not.toContain(`oral:${wiki}`); expect(out).not.toContain(`oral:${wait}`);
    expect(out).not.toContain("ada@example.org");
    expect(await exportOral(env, gh.fetcher)).toBeNull(); // unchanged
    await wpost(c, `oral/${open}/withdraw`, {});
    expect(await exportOral(env, gh.fetcher)).toEqual({ recordings: 0 }); // a withdrawn recording leaves the dataset file
    expect(text(gh.files.get("oral/recordings.jsonl")!.content)).toBe("");
  });
  it("does nothing, and makes no GitHub call, when nothing was shared in the open", async () => {
    const gh = github();
    expect(await exportOral(env, gh.fetcher)).toBeNull();
    const c = await writer();
    await decide(await pending(c, { consent: "wiki" }), "accept");
    expect(await exportOral(env, gh.fetcher)).toBeNull();
    expect(gh.files.size).toBe(0);
    await runNightly(env, gh.fetcher);
    expect(gh.files.has("oral/recordings.jsonl")).toBe(false);
  });
  it("the off-site backup copies the oral/ prefix", async () => {
    await env.DB.prepare("DELETE FROM offsite_copies").run();
    await env.AUDIO.put("oral/9/1.webm", "segment-bytes");
    const put: string[] = [];
    const fetcher = (async (input: Request) => {
      const req = input as Request;
      if (req.method === "PUT") { put.push(decodeURIComponent(new URL(req.url).pathname.replace(/^\/bk\//, ""))); await req.arrayBuffer(); }
      return req.method === "HEAD" ? new Response(null, { status: 404 }) : new Response("<ListBucketResult></ListBucketResult>");
    }) as unknown as typeof fetch;
    const cfg = { ...env, B2_KEY_ID: "K", B2_APP_KEY: "S", B2_ENDPOINT: "https://s3.example.test", B2_BUCKET: "bk", B2_REGION: "us-east-005" } as typeof env;
    await runOffsite(cfg, Date.UTC(2026, 11, 7, 3, 30), fetcher);
    expect(put).toContain("files/audio/oral/9/1.webm");
    await env.AUDIO.delete("oral/9/1.webm");
  });
});

describe("recorder logic (oralcore.js)", () => {
  it("counts only time spent recording, and marks are kept in time order", () => {
    let c = core.startClock(core.newClock(), 1000);
    expect(core.elapsed(c, 4000)).toBe(3000);
    c = core.pauseClock(c, 4000);
    expect(core.elapsed(c, 90_000)).toBe(3000);
    expect(core.pauseClock(c, 99_999)).toBe(c);
    c = core.startClock(c, 100_000);
    expect(core.elapsed(c, 102_000)).toBe(5000);
    let m = core.addMark([], 0, core.CONSENT_LABEL);
    m = core.addMark(m, 65_400, "  Grandparents ");
    m = core.addMark(m, 12_000, "x".repeat(300));
    expect(m.map((x) => x.ms)).toEqual([0, 12_000, 65_400]);
    expect(m[1].label).toHaveLength(120);
    expect(m[2].label).toBe("Grandparents");
  });
  it("starts a new segment every 5 minutes and stops at 90", () => {
    expect(core.shouldRotate(0, 299_999)).toBe(false);
    expect(core.shouldRotate(0, 300_000)).toBe(true);
    expect(core.shouldRotate(300_000, 599_999)).toBe(false);
    expect(core.shouldStop(5_399_999)).toBe(false);
    expect(core.shouldStop(5_400_000)).toBe(true);
  });
  it("finds the part and offset for a time, and formats minutes", () => {
    const d = [300_000, 300_000, 120_000];
    expect(core.segmentRanges(d)).toEqual([{ n: 1, startMs: 0, endMs: 300_000 }, { n: 2, startMs: 300_000, endMs: 600_000 }, { n: 3, startMs: 600_000, endMs: 720_000 }]);
    expect(core.locate(d, 0)).toEqual({ n: 1, offsetMs: 0 });
    expect(core.locate(d, 300_000)).toEqual({ n: 2, offsetMs: 0 });
    expect(core.locate(d, 750_000)).toEqual({ n: 3, offsetMs: 150_000 > 120_000 ? 120_000 : 150_000 });
    expect(core.locate([], 5)).toBeNull();
    expect(core.fmtTime(750_000)).toBe("12:30");
    expect(core.fmtTime(3_723_000)).toBe("1:02:03");
    expect(core.parseTime("12:30")).toBe(750);
    expect(core.parseTime("1:02:03")).toBe(3723);
    expect(core.parseTime("page 4")).toBeNull();
    expect(core.parseT("#t=750")).toBe(750);
    expect(core.parseT("#x")).toBeNull();
  });
  it("sends parts in order, backs off after a failure, and only confirms on the same hash", () => {
    const q = [core.newItem(1, 2, "bb"), core.newItem(1, 1, "aa"), core.newItem(1, 3, "cc")];
    expect(core.nextToSend(q, 0)!.n).toBe(1);
    const failed = core.failed(q[1], 10_000);
    expect(failed).toMatchObject({ tries: 1, nextTryAt: 12_000 });
    expect(core.nextToSend([failed, q[0]], 10_000)!.n).toBe(2);
    expect(core.nextToSend([failed], 12_000)!.n).toBe(1);
    expect(core.failed({ ...failed, tries: 10 }, 0).nextTryAt).toBe(60_000);
    expect(core.confirmed(q[1], "other").sent).toBe(false);
    expect(core.canDelete(q[1], "aa")).toBe(true);
    expect(core.canDelete(q[1], undefined)).toBe(false);
    const sent = [core.confirmed(q[1], "aa"), q[0], q[2]];
    expect(core.progress(sent)).toEqual({ sent: 1, total: 3, done: false, text: "1 of 3 parts sent" });
    expect(core.nextToSend(sent, 0)!.n).toBe(2);
    expect(core.progress([core.confirmed(q[0], "bb")]).text).toBe("1 of 1 part sent");
    expect(core.progress([])).toMatchObject({ done: false, total: 0 });
  });
});

describe("the page words", () => {
  it("keeps the prompts and the consent words in one file, matching what the server records", () => {
    expect(PROMPTS).toHaveLength(10);
    expect(PROMPTS[0].pck).toBe("Na min, na pa leh na nu min, na suahna mun leh kum.");
    for (const p of PROMPTS) { expect(p.pck).toBeTruthy(); expect(p.en).toBeTruthy(); }
    expect(CHOICES.map((c) => c.value)).toEqual(["open", "wiki", "archive"]);
    const terms = { open: TERMS.oralOpen, wiki: TERMS.oralWiki, archive: TERMS.oralArchive };
    for (const c of CHOICES) { expect(c.en).toBe(terms[c.value as keyof typeof terms]); expect(promptsSrc).toContain(c.en); }
  });
  it("the recording page is static, has every part the script reads, and is linked from /write/", async () => {
    const html = (await import("../public/record/index.html?raw")).default;
    const js = (await import("../public/record/record.js?raw")).default;
    for (const id of [...js.matchAll(/\$\("([^"]+)"\)/g)].map((m) => m[1])) expect(html, id).toContain(`id="${id}"`);
    expect(html).toContain('type="module" src="/record/record.js"');
    expect((await import("../public/write/write.js?raw")).default).toContain('href: "/record/"');
  });
});
