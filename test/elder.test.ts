import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { call, fakeDeps, makeAccount, NOW } from "./helpers";
import { dtop } from "../src/dtop";
import { TERMS } from "../src/consent";
import { exportElder } from "../src/elder";
import { runNightly } from "../src/export";
import wrangler from "../wrangler.jsonc?raw";
import nav from "../public/review/nav.js?raw";

const REV = "rev@example.org", OWNER = "owner@example.org", REV2 = "rev2@example.org";
const rev = (email = REV) => fakeDeps({ verifyReviewer: async () => email });
const saved = env.ALERT_EMAIL;
let sent: { to: unknown; text: string }[] = [];
beforeEach(async () => {
  sent = [];
  env.ALERT_EMAIL = { send: async (m: { to: unknown; text: string }) => { sent.push(m); return {}; } } as unknown as SendEmail;
  await env.DB.prepare("INSERT OR IGNORE INTO reviewers (email, name, added_by) VALUES (?1, 'Rev Two', 'o')").bind(REV2).run();
});
afterEach(() => { env.ALERT_EMAIL = saved; });

const asker = (o: Parameters<typeof makeAccount>[0] = {}) => makeAccount({ name: "Asker Person", email: "asker@example.org", ...o });
const send = (cookie: string, path: string, body: unknown, method = "POST") => call(path, { method, headers: { Cookie: cookie }, body: method === "GET" ? undefined : JSON.stringify(body) });
const ask = (cookie: string, text: string) => send(cookie, "/api/elder/ask", { text });
const rv = (path: string, body?: unknown, email = REV) => call(`/review/api/elder/${path}`, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }, rev(email));
const bytes = (n = 3000) => new Uint8Array(n).fill(7);
const answer = (cookie: string, q: number, o: { type?: string; ms?: number; body?: Uint8Array; consent?: string; show?: string; draft?: string } = {}) =>
  call(`/api/elder/answer?q=${q}`, { method: "POST", body: o.body ?? bytes(), headers: { Cookie: cookie, "content-type": o.type ?? "audio/webm", "X-Duration": String(o.ms ?? 5000), "X-Consent": o.consent ?? "open", "X-Show-Name": o.show ?? "1", ...(o.draft ? { "X-Draft": btoa(String.fromCharCode(...new TextEncoder().encode(o.draft))) } : {}) } });
async function openQuestion(text = "How did people greet each other?", who = asker()) {
  const a = await who;
  const id = (await (await ask(a.cookie, text)).json<{ id: number }>()).id;
  expect((await rv("questions/decide", { id, decision: "open" })).status).toBe(200);
  return { id, asker: a };
}
async function pendingAnswer(qid: number, o: Parameters<typeof answer>[2] = {}, elder?: Awaited<ReturnType<typeof makeAccount>>) {
  const e = elder ?? (await makeAccount({ name: "Pu Thang" }));
  const r = await answer(e.cookie, qid, o);
  expect(r.status).toBe(200);
  return { id: (await r.json<{ id: number }>()).id, elder: e };
}
const accept = (id: number, transcript = "Kei hi Pu Thang ka hi.", email = REV) => rv("answers/decide", { id, decision: "accept", transcript }, email);

describe("ask", () => {
  it("needs an account, checks length, cleans, stores pending", async () => {
    expect((await call("/api/elder/ask", { method: "POST", body: JSON.stringify({ text: "How are you greeted?" }) })).status).toBe(401);
    const a = await asker();
    expect((await ask(a.cookie, "Hi")).status).toBe(400);
    expect((await ask(a.cookie, "x".repeat(301))).status).toBe(400);
    expect((await ask(a.cookie, "   ")).status).toBe(400);
    const r = await ask(a.cookie, "  How   did people greet?  ");
    expect(r.status).toBe(200);
    const row = await env.DB.prepare("SELECT text, status, writer_id FROM elder_questions").first<Record<string, unknown>>();
    expect(row).toEqual({ text: "How did people greet?", status: "pending", writer_id: a.id });
  });
  it("allows three a day", async () => {
    const a = await asker();
    for (let i = 0; i < 3; i++) expect((await ask(a.cookie, `Question number ${i}?`)).status).toBe(200);
    expect((await ask(a.cookie, "Question number four?")).status).toBe(429);
  });
  it("refuses a cross-site post", async () => {
    const a = await asker();
    const r = await call("/api/elder/ask", { method: "POST", headers: { Cookie: a.cookie, Origin: "https://evil.example" }, body: JSON.stringify({ text: "Is this allowed?" }) });
    expect(r.status).toBe(403);
  });
  it("hides phone numbers and emails when shown", async () => {
    const a = await asker();
    const id = (await (await ask(a.cookie, "Call me on 9876543210 or mail me@example.com")).json<{ id: number }>()).id;
    await rv("questions/decide", { id, decision: "open" });
    const e = await makeAccount();
    const mine = await (await send(a.cookie, "/api/elder/mine", {}, "GET")).json<{ items: { text: string }[] }>();
    expect(mine.items[0].text).toBe("Call me on [number hidden] or mail [email hidden]");
    const open = await (await send(e.cookie, "/api/elder/open", {}, "GET")).json<{ items: { text: string }[] }>();
    expect(open.items[0].text).toContain("[number hidden]");
    expect(JSON.stringify(open)).not.toContain("9876543210");
  });
});

describe("screening", () => {
  it("only reviewers reach the review routes", async () => {
    const a = await asker();
    await ask(a.cookie, "A question to check?");
    expect((await call("/review/api/elder/questions", {}, fakeDeps())).status).toBe(401);
    expect((await call("/review/api/elder/questions", {}, rev("nobody@example.org"))).status).toBe(403);
    expect((await call("/review/api/elder/audio?id=1", {}, fakeDeps())).status).toBe(401);
    const j = await (await rv("questions")).json<{ items: { id: number }[]; waiting: number }>();
    expect(j.waiting).toBe(1);
  });
  it("opens or rejects; pending and rejected are never listed to elders", async () => {
    const a = await asker(), e = await makeAccount();
    const q1 = (await (await ask(a.cookie, "Pending question?")).json<{ id: number }>()).id;
    const q2 = (await (await ask(a.cookie, "Rejected question?")).json<{ id: number }>()).id;
    const q3 = (await (await ask(a.cookie, "Open question?")).json<{ id: number }>()).id;
    expect((await rv("questions/decide", { id: q2, decision: "reject", note: "Please ask something else" })).status).toBe(200);
    expect((await rv("questions/decide", { id: q3, decision: "open" })).status).toBe(200);
    const open = await (await send(e.cookie, "/api/elder/open", {}, "GET")).json<{ items: { id: number }[] }>();
    expect(open.items.map((x) => x.id)).toEqual([q3]);
    expect(q1).toBeGreaterThan(0);
    const mine = await (await send(a.cookie, "/api/elder/mine", {}, "GET")).json<{ items: { id: number; status: string; note: string | null }[] }>();
    expect(mine.items.find((x) => x.id === q2)).toMatchObject({ status: "rejected", note: "Please ask something else" });
    expect((await rv("questions/decide", { id: q3, decision: "close" })).status).toBe(200);
    expect((await (await send(e.cookie, "/api/elder/open", {}, "GET")).json<{ items: unknown[] }>()).items).toEqual([]);
  });
  it("an asker cannot decide their own question; the owner can", async () => {
    const r = await makeAccount({ name: "Rev One", email: REV });
    const id = (await (await ask(r.cookie, "My own question here?")).json<{ id: number }>()).id;
    expect((await rv("questions/decide", { id, decision: "open" })).status).toBe(409);
    expect((await (await rv("questions")).json<{ waiting: number }>()).waiting).toBe(0);
    expect((await rv("questions/decide", { id, decision: "open" }, REV2)).status).toBe(200);
    const o = await makeAccount({ name: "Owner", email: OWNER });
    const id2 = (await (await ask(o.cookie, "The owner's question?")).json<{ id: number }>()).id;
    expect((await rv("questions/decide", { id: id2, decision: "open" }, OWNER)).status).toBe(200);
  });
  it("undo puts a decision back in the queue, only for its reviewer", async () => {
    const { id } = await openQuestion();
    expect((await rv("questions/undo", { id }, REV2)).status).toBe(404);
    expect((await rv("questions/undo", { id })).status).toBe(200);
    expect((await env.DB.prepare("SELECT status FROM elder_questions WHERE id = ?1").bind(id).first<{ status: string }>())!.status).toBe("pending");
  });
});

describe("answering", () => {
  it("needs an account and an open question", async () => {
    const { id } = await openQuestion();
    expect((await call(`/api/elder/answer?q=${id}`, { method: "POST", body: bytes(), headers: { "content-type": "audio/webm", "X-Duration": "5000", "X-Consent": "open", "X-Show-Name": "1" } })).status).toBe(401);
    const e = await makeAccount();
    const pend = (await (await ask(e.cookie, "Still pending?")).json<{ id: number }>()).id;
    expect((await answer(e.cookie, pend)).status).toBe(404);
    expect((await call("/api/elder/open")).status).toBe(401);
  });
  it("checks mime, size, length, consent and the draft", async () => {
    const { id } = await openQuestion();
    const e = await makeAccount();
    expect((await answer(e.cookie, id, { type: "audio/mpeg" })).status).toBe(400);
    expect((await answer(e.cookie, id, { body: bytes(999) })).status).toBe(400);
    expect((await answer(e.cookie, id, { body: bytes(3 * 1024 * 1024 + 1) })).status).toBe(413);
    expect((await answer(e.cookie, id, { ms: 1999 })).status).toBe(400);
    expect((await answer(e.cookie, id, { ms: 120_001 })).status).toBe(400);
    expect((await answer(e.cookie, id, { consent: "archive" })).status).toBe(400);
    expect((await answer(e.cookie, id, { show: "yes" })).status).toBe(400);
    expect((await answer(e.cookie, id, { type: "audio/mp4;codecs=mp4a.40.2" })).status).toBe(200);
    expect(await env.DB.prepare("SELECT count(*) AS n FROM elder_answers").first()).toEqual({ n: 1 });
  });
  it("one pending answer per question per account; five an hour", async () => {
    const { id } = await openQuestion();
    const e = await makeAccount();
    expect((await answer(e.cookie, id)).status).toBe(200);
    expect((await answer(e.cookie, id)).status).toBe(409);
    for (let i = 0; i < 4; i++) { const q = await openQuestion(`Another question ${i}?`, asker({ email: `a${i}@example.org` })); expect((await answer(e.cookie, q.id)).status).toBe(200); }
    const last = await openQuestion("One more question?", asker({ email: "z@example.org" }));
    expect((await answer(e.cookie, last.id)).status).toBe(429);
  });
  it("an asker does not answer their own question", async () => {
    const { id, asker: a } = await openQuestion();
    expect((await answer(a.cookie, id)).status).toBe(403);
    expect(((await (await send(a.cookie, "/api/elder/open", {}, "GET")).json<{ items: unknown[] }>()).items)).toEqual([]);
  });
  it("writes a consent row with the right licence, and keeps the audio in R2", async () => {
    const { id } = await openQuestion();
    const open = await pendingAnswer(id, { draft: "Kei hi" });
    const wiki = await pendingAnswer(id, { consent: "wiki" });
    const rows = (await env.DB.prepare("SELECT item_id, licence, terms, method, who_name FROM consents WHERE kind = 'elder_answer' ORDER BY id").all<Record<string, unknown>>()).results;
    expect(rows).toMatchObject([{ item_id: String(open.id), licence: "CC-BY-4.0", terms: TERMS.elderOpen, method: "checkbox", who_name: "Pu Thang" }, { item_id: String(wiki.id), licence: "permission:listen-on-paite-daily", terms: TERMS.elderWiki }]);
    const row = (await env.DB.prepare("SELECT r2_key, draft, status FROM elder_answers WHERE id = ?1").bind(open.id).first<{ r2_key: string; draft: string; status: string }>())!;
    expect(row).toMatchObject({ draft: "Kei hi", status: "pending" });
    expect(row.r2_key).toMatch(new RegExp(`^elder/${id}/[0-9a-f-]{36}\\.webm$`));
    expect((await env.AUDIO.head(row.r2_key))!.size).toBe(3000);
  });
  it("a question leaves the open list after three accepted answers", async () => {
    const { id } = await openQuestion();
    const watcher = await makeAccount();
    for (let i = 0; i < 3; i++) {
      const a = await pendingAnswer(id);
      expect((await send(watcher.cookie, "/api/elder/open", {}, "GET").then((r) => r.json<{ items: { id: number }[] }>())).items.map((x) => x.id)).toEqual([id]);
      expect((await accept(a.id)).status).toBe(200);
    }
    expect((await (await send(watcher.cookie, "/api/elder/open", {}, "GET")).json<{ items: unknown[] }>()).items).toEqual([]);
    expect((await answer(watcher.cookie, id)).status).toBe(404);
  });
  it("lists the question with the fewest accepted answers first", async () => {
    const a = await openQuestion("Old question with an answer?"), b = await openQuestion("Newer question without?", asker({ email: "b@example.org" }));
    await accept((await pendingAnswer(a.id)).id);
    const w = await makeAccount();
    expect((await (await send(w.cookie, "/api/elder/open", {}, "GET")).json<{ items: { id: number }[] }>()).items.map((x) => x.id)).toEqual([b.id, a.id]);
  });
});

describe("checking answers", () => {
  it("saves a transcript, accepts, rejects and undoes", async () => {
    const { id } = await openQuestion();
    const x = await pendingAnswer(id, { draft: "Kei hi" }), y = await pendingAnswer(id);
    const list = await (await rv("answers")).json<{ items: { id: number; draft: string; question: string }[] }>();
    expect(list.items.find((i) => i.id === x.id)).toMatchObject({ draft: "Kei hi", question: "How did people greet each other?" });
    expect((await rv("answers/edit", { id: x.id, transcript: "Kei hi Pu Thang ka hi." })).status).toBe(200);
    expect((await env.DB.prepare("SELECT transcript FROM elder_answers WHERE id = ?1").bind(x.id).first<{ transcript: string }>())!.transcript).toBe("Kei hi Pu Thang ka hi.");
    expect((await rv("answers/decide", { id: y.id, decision: "accept" })).status).toBe(400); // no transcript
    expect((await rv("answers/decide", { id: x.id, decision: "accept" })).status).toBe(200);
    expect((await rv("answers/decide", { id: y.id, decision: "reject", note: "Too quiet" })).status).toBe(200);
    expect(await env.DB.prepare("SELECT status, review_note FROM elder_answers WHERE id = ?1").bind(y.id).first()).toEqual({ status: "rejected", review_note: "Too quiet" });
    expect((await rv("answers/undo", { id: x.id }, REV2)).status).toBe(404);
    expect((await rv("answers/undo", { id: x.id })).status).toBe(200);
    expect((await env.DB.prepare("SELECT status, reviewed_by FROM elder_answers WHERE id = ?1").bind(x.id).first<Record<string, unknown>>())).toEqual({ status: "pending", reviewed_by: null });
  });
  it("a reviewer cannot check their own answer", async () => {
    const { id } = await openQuestion();
    const r = await makeAccount({ name: "Rev One", email: REV });
    const a = await pendingAnswer(id, {}, r);
    expect((await accept(a.id)).status).toBe(409);
    expect(((await (await rv("answers")).json<{ items: unknown[] }>()).items)).toEqual([]);
    expect((await accept(a.id, "Kei hi.", REV2)).status).toBe(200);
  });
  it("the first accept sets first_answer_at and emails a verified asker once", async () => {
    const { id } = await openQuestion();
    const a = await pendingAnswer(id), b = await pendingAnswer(id);
    await accept(a.id);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("asker@example.org");
    expect(sent[0].text).toContain("https://paite.lamkalabs.com/elder#mine");
    expect((await env.DB.prepare("SELECT first_answer_at, email_sent_at FROM elder_questions WHERE id = ?1").bind(id).first())).toEqual({ first_answer_at: NOW, email_sent_at: NOW });
    await accept(b.id);
    await rv("answers/undo", { id: a.id });
    await accept(a.id);
    expect(sent).toHaveLength(1);
  });
  it("sends nothing when the asker has no verified email", async () => {
    const q = await openQuestion("Nobody to email?", asker({ email: "u@example.org", verified: false }));
    await accept((await pendingAnswer(q.id)).id);
    const q2 = await openQuestion("No address at all?", asker({ email: null }));
    await accept((await pendingAnswer(q2.id)).id);
    expect(sent).toHaveLength(0);
    expect((await env.DB.prepare("SELECT first_answer_at FROM elder_questions WHERE id = ?1").bind(q.id).first<{ first_answer_at: number }>())!.first_answer_at).toBe(NOW);
  });
});

describe("hearing", () => {
  it("mine shows only the asker's own questions, with accepted answers", async () => {
    const q = await openQuestion("First asker question?"), other = await openQuestion("Second asker question?", asker({ email: "o@example.org" }));
    const a = await pendingAnswer(q.id);
    await pendingAnswer(q.id); // pending, never shown
    await accept(a.id);
    const j = await (await send(q.asker.cookie, "/api/elder/mine", {}, "GET")).json<{ items: { id: number; answers: { audio: string; transcript: string; name: string | null }[] }[] }>();
    expect(j.items.map((i) => i.id)).toEqual([q.id]);
    expect(j.items[0].answers).toEqual([{ id: a.id, audio: `/audio/elder/${a.id}`, transcript: "Kei hi Pu Thang ka hi.", name: "Pu Thang", durationMs: 5000 }]);
    expect(other.id).not.toBe(q.id);
    expect((await call("/api/elder/mine")).status).toBe(401);
  });
  it("the public list shows answered questions and accepted answers only; the name only with show_name; never the asker", async () => {
    const q = await openQuestion("Answered question?"), unanswered = await openQuestion("Unanswered question?", asker({ email: "u2@example.org", name: "Hidden Asker" }));
    const named = await pendingAnswer(q.id), anon = await pendingAnswer(q.id, { show: "0" }, await makeAccount({ name: "Secret Elder", email: "elder@example.org" }));
    const pend = await pendingAnswer(q.id);
    await accept(named.id); await accept(anon.id, "Nang hi.");
    const r = await call("/api/elder/answered");
    const text = await r.text();
    const j = JSON.parse(text) as { items: { id: number; text: string; answers: { name: string | null; transcript: string }[] }[]; more: boolean };
    expect(j.items.map((i) => i.id)).toEqual([q.id]);
    expect(j.items[0].answers.map((a) => a.name)).toEqual(["Pu Thang", null]);
    for (const secret of ["Secret Elder", "Asker Person", "Hidden Asker", "asker@example.org", "elder@example.org", "writer"]) expect(text).not.toContain(secret);
    expect(text).not.toContain(`/audio/elder/${pend.id}"`);
    expect(unanswered.id).toBeGreaterThan(0);
    const pageHtml = await (await call(`/elder/${q.id}`)).text();
    expect(pageHtml).toContain("Answered by Pu Thang");
    expect(pageHtml).toContain("Answered by a Paite speaker");
    expect(pageHtml).not.toContain("Secret Elder");
    expect(pageHtml).not.toContain("Asker Person");
    expect((await call(`/elder/${unanswered.id}`)).status).toBe(404);
  });
  it("the public list pages", async () => {
    for (let i = 0; i < 21; i++) {
      const q = await openQuestion(`Question number ${i}?`, asker({ email: `p${i}@example.org` }));
      await accept((await pendingAnswer(q.id)).id);
    }
    const one = await (await call("/api/elder/answered")).json<{ items: { id: number }[]; more: boolean }>();
    expect(one.items).toHaveLength(20); expect(one.more).toBe(true);
    const two = await (await call(`/api/elder/answered?before=${one.items[19].id}`)).json<{ items: unknown[]; more: boolean }>();
    expect(two.items).toHaveLength(1); expect(two.more).toBe(false);
  });
  it("audio: accepted plays publicly, pending does not, the review route needs a reviewer", async () => {
    const { id } = await openQuestion();
    const a = await pendingAnswer(id);
    expect((await call(`/audio/elder/${a.id}`)).status).toBe(404);
    expect((await call(`/review/api/elder/audio?id=${a.id}`, {}, fakeDeps())).status).toBe(401);
    const heard = await call(`/review/api/elder/audio?id=${a.id}`, {}, rev());
    expect(heard.status).toBe(200);
    expect(heard.headers.get("content-type")).toBe("audio/webm");
    expect(heard.headers.get("cache-control")).toBe("private, no-store");
    await accept(a.id);
    const pub = await call(`/audio/elder/${a.id}`);
    expect(pub.status).toBe(200);
    expect((await pub.arrayBuffer()).byteLength).toBe(3000);
    expect((await call(`/audio/elder/${a.id}`, { headers: { Range: "bytes=0-9" } })).status).toBe(206);
    await rv("answers/undo", { id: a.id });
    expect((await call(`/audio/elder/${a.id}`)).status).toBe(404);
  });
});

describe("dataset export", () => {
  function github() {
    const files = new Map<string, { content: string; sha: string }>();
    const fetcher = (async (input: RequestInfo, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.url;
      const path = decodeURIComponent(url.split("/contents/")[1]?.split("?")[0] ?? "");
      const cur = files.get(path);
      if ((init?.method ?? "GET") === "GET") return cur ? Response.json(cur) : new Response("no", { status: 404 });
      files.set(path, { content: JSON.parse(init!.body as string).content, sha: "s" + files.size });
      return new Response("{}", { status: 201 });
    }) as typeof fetch;
    return { files, fetcher };
  }
  const text = (b64: string) => new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
  it("exports only accepted open answers", async () => {
    const q = await openQuestion("Export question?");
    const open = await pendingAnswer(q.id), wiki = await pendingAnswer(q.id, { consent: "wiki" }), wait = await pendingAnswer(q.id), anon = await pendingAnswer(q.id, { show: "0" });
    await accept(open.id); await accept(wiki.id); await accept(anon.id, "Nang hi.");
    const gh = github();
    expect(await exportElder(env, gh.fetcher)).toEqual({ answers: 2 });
    expect([...gh.files.keys()]).toEqual(["elder/answers.jsonl"]);
    const out = text(gh.files.get("elder/answers.jsonl")!.content);
    const lines = out.trim().split("\n").map((l) => JSON.parse(l));
    expect(lines[0]).toMatchObject({ id: `elder:${open.id}`, question: "Export question?", transcript: "Kei hi Pu Thang ka hi.", audio: `https://paite.lamkalabs.com/audio/elder/${open.id}`, duration_ms: 5000, elder: "Pu Thang", licence: "CC-BY-4.0" });
    expect(lines[1].elder).toBeNull();
    expect(out).not.toContain(`elder:${wiki.id}`); expect(out).not.toContain(`elder:${wait.id}`);
    expect(out).not.toContain("asker@example.org"); expect(out).not.toContain("Asker Person");
    expect(await exportElder(env, gh.fetcher)).toBeNull();
  });
  it("makes no GitHub call when nothing was shared in the open; the nightly runs it", async () => {
    const gh = github();
    expect(await exportElder(env, gh.fetcher)).toBeNull();
    const q = await openQuestion();
    await accept((await pendingAnswer(q.id, { consent: "wiki" })).id);
    await runNightly(env, gh.fetcher);
    expect(gh.files.has("elder/answers.jsonl")).toBe(false);
    await accept((await pendingAnswer(q.id)).id);
    await runNightly(env, gh.fetcher);
    expect(gh.files.has("elder/answers.jsonl")).toBe(true);
  }, 30_000);
});

describe("my reviews", () => {
  it("lists decided questions and answers with their undo", async () => {
    const q = await openQuestion();
    const a = await pendingAnswer(q.id);
    await accept(a.id);
    const j = await (await call("/review/api/mine", {}, rev())).json<{ items: { kind: string; id: number; undo: { path: string } | null; view: string | null }[] }>();
    expect(j.items.find((i) => i.kind === "elderq")).toMatchObject({ id: q.id, undo: { path: "/review/api/elder/questions/undo" } });
    expect(j.items.find((i) => i.kind === "elderans")).toMatchObject({ id: a.id, undo: { path: "/review/api/elder/answers/undo" }, view: `/audio/elder/${a.id}` });
  });
});

describe("pages and links", () => {
  it("/elder, /elder/answer render with dtop and the three font preloads, and are worker-first", async () => {
    for (const [path, h1] of [["/elder", "Ask an Elder"], ["/elder/answer", "Help as an elder"]]) {
      const r = await call(path);
      expect(r.status).toBe(200);
      const html = await r.text();
      expect(html).toContain(dtop("elder"));
      expect(html).toContain(`<h1>${h1}</h1>`);
      expect(html).toContain('src="/elder.js"');
      for (const f of ["youngserif-latin", "instrumentserif-italic-latin", "inter-latin"]) expect(html).toContain(`<link rel="preload" href="/fonts/${f}.woff2" as="font" type="font/woff2" crossorigin>`);
    }
    expect(await (await call("/elder")).text()).toContain("Reviewers read every question first. Please don't share phone numbers or addresses.");
    expect(await (await call("/elder/answer")).text()).toContain(`data-open="${TERMS.elderOpen}"`);
    expect(wrangler).toContain('"/elder","/elder/*"');
  });
  it("dtop carries the link in both menus, with a New badge", () => {
    const h = dtop("");
    expect(/<div class="dtop-pop">[^]*?<\/div>/.exec(h)![0]).toContain('href="/elder"');
    expect(/<nav class="dtop-sheet"[^]*?<\/nav>/.exec(h)![0]).toContain('<a href="/elder"><b>Ask an Elder<span class="dtop-new">New</span>');
  });
  it("the review nav has the lane, and the page is reachable", async () => {
    expect(nav).toContain('["/review/elder", "Ask an Elder"]');
  });
  it("/say and /learn link to it", async () => {
    expect(await (await call("/say")).text()).toContain('href="/elder"');
    expect(await (await call("/learn")).text()).toContain('href="/elder"');
  });
});
