import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { call, fakeDeps, makeAccount } from "./helpers";
import { dtop } from "../src/dtop";
import { TERMS } from "../src/consent";
import { exportAttempts } from "../src/attempts";
import { VERIFIED } from "../src/recordings";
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

const learner = (o: Parameters<typeof makeAccount>[0] = {}) => makeAccount({ name: "Learner Person", email: "learner@example.org", ...o });
const post = (cookie: string, path: string, body: unknown) => call(path, { method: "POST", headers: { Cookie: cookie }, body: JSON.stringify(body) });
const submit = (cookie: string, english = "I am a teacher.", attempt = "Kei hi.", emailMe = false) => post(cookie, "/api/try", { english, attempt, emailMe });
const rv = (path: string, body?: unknown, email = REV) => call(`/review/api/attempts/${path}`, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }, rev(email));
const decide = (body: unknown, email = REV) => rv("decide", body, email);
async function pending(o: { english?: string; attempt?: string; emailMe?: boolean; who?: Awaited<ReturnType<typeof makeAccount>> } = {}) {
  const who = o.who ?? (await learner());
  const r = await submit(who.cookie, o.english, o.attempt, o.emailMe);
  expect(r.status).toBe(200);
  return { id: (await r.json<{ id: number }>()).id, who };
}
const verified = async () => (await env.DB.prepare(`SELECT * FROM (${VERIFIED})`).all<{ reviewId: number; paite: string; english: string }>()).results;

describe("submit", () => {
  it("needs an account, checks lengths, refuses an attempt equal to the English, writes consent", async () => {
    expect((await call("/api/try", { method: "POST", account: false, body: JSON.stringify({ english: "Hello there", attempt: "Nang hi" }) })).status).toBe(401);
    const a = await learner();
    expect((await submit(a.cookie, "x", "Kei hi.")).status).toBe(400);
    expect((await submit(a.cookie, "I am here.", "k")).status).toBe(400);
    expect((await submit(a.cookie, "x".repeat(301), "Kei hi.")).status).toBe(400);
    expect((await submit(a.cookie, "I am here.", "i am here.")).status).toBe(400);
    const { id } = await pending({ who: a });
    expect(await env.DB.prepare("SELECT status, writer_id, email_me FROM learner_attempts WHERE id = ?1").bind(id).first()).toEqual({ status: "pending", writer_id: a.id, email_me: 0 });
    const c = await env.DB.prepare("SELECT kind, item_id, licence, terms, method FROM consents WHERE kind = 'learner_attempt'").first();
    expect(c).toEqual({ kind: "learner_attempt", item_id: String(id), licence: "CC-BY-4.0", terms: TERMS.learnerAttempt, method: "notice" });
  });
  it("allows ten a day", async () => {
    const a = await learner();
    for (let i = 0; i < 10; i++) expect((await submit(a.cookie, `Sentence number ${i}.`)).status).toBe(200);
    expect((await submit(a.cookie, "One more sentence.")).status).toBe(429);
  });
});

describe("queue", () => {
  it("is for reviewers only and shows no learner name", async () => {
    await pending();
    expect((await call("/review/api/attempts/queue", {}, fakeDeps({ verifyReviewer: async () => null }))).status).toBe(401);
    const t = await (await rv("queue")).text();
    expect(JSON.parse(t).items).toHaveLength(1);
    expect(t).not.toContain("Learner Person"); expect(t).not.toContain("learner@example.org");
    expect((await (await rv("waiting")).json<{ n: number }>()).n).toBe(1);
  });
});

describe("decide", () => {
  it("correct needs a changed Paite line and a note, then makes the verified pair", async () => {
    const { id } = await pending();
    expect((await decide({ id, action: "correct", corrected: "Kei hi.", note: "Good try here" })).status).toBe(400);
    expect((await decide({ id, action: "correct", corrected: "Kei hi ka.", note: "no" })).status).toBe(400);
    expect((await decide({ id, action: "correct", corrected: "Kei hi ka.", note: "The ending shows who speaks." , english: "I am a teacher!" })).status).toBe(200);
    const a = await env.DB.prepare("SELECT status, corrected, english_final, note, reviewed_by, sentence_id, review_id FROM learner_attempts WHERE id = ?1").bind(id).first<Record<string, unknown>>();
    expect(a).toMatchObject({ status: "corrected", corrected: "Kei hi ka.", english_final: "I am a teacher!", reviewed_by: REV });
    expect(await verified()).toEqual([{ reviewId: a!.review_id, sentenceId: a!.sentence_id, paite: "Kei hi ka.", english: "I am a teacher!" }]);
    expect(await env.DB.prepare("SELECT source, status, direction FROM sentences WHERE id = ?1").bind(a!.sentence_id).first()).toEqual({ source: "attempt", status: "verified", direction: "en2pai" });
    expect(await env.DB.prepare("SELECT paite, status, contributor_name FROM answers WHERE sentence_id = ?1").bind(a!.sentence_id).first()).toEqual({ paite: "Kei hi.", status: "accepted", contributor_name: null });
    expect((await decide({ id, action: "right" })).status).toBe(404);
  });
  it("right makes a pair with the attempt as the Paite; a taken English line still gets its own sentence", async () => {
    await env.DB.prepare("INSERT INTO sentences (english, english_key, source) VALUES ('I am a teacher.', 'i am a teacher.', 'deepseek')").run();
    const { id } = await pending();
    expect((await decide({ id, action: "right", note: "Well done" })).status).toBe(200);
    expect((await env.DB.prepare("SELECT status FROM learner_attempts WHERE id = ?1").bind(id).first<{ status: string }>())!.status).toBe("correct");
    expect(await verified()).toMatchObject([{ paite: "Kei hi.", english: "I am a teacher." }]);
  });
  it("not_taken needs a note and makes no pair", async () => {
    const { id } = await pending();
    expect((await decide({ id, action: "not_taken" })).status).toBe(400);
    expect((await decide({ id, action: "not_taken", note: "We could not tell what this means." })).status).toBe(200);
    expect(await verified()).toEqual([]);
    expect((await env.DB.prepare("SELECT count(*) AS n FROM sentences").first<{ n: number }>())!.n).toBe(0);
  });
  it("blocks your own attempt, except for the owner", async () => {
    const mine = await makeAccount({ name: "Rev Writer", email: REV });
    const { id } = await pending({ who: mine });
    expect((await decide({ id, action: "right" })).status).toBe(409);
    expect((await (await rv("queue")).json<{ items: unknown[] }>()).items).toHaveLength(0);
    const o = await makeAccount({ name: "Owner Writer", email: OWNER });
    const own = await pending({ who: o });
    expect((await decide({ id: own.id, action: "right" }, OWNER)).status).toBe(200);
  });
});

describe("undo", () => {
  it("goes back to pending and the pair is no longer verified", async () => {
    const { id } = await pending();
    await decide({ id, action: "right" });
    expect((await rv("undo", { id }, REV2)).status).toBe(404);
    expect((await rv("undo", { id })).status).toBe(200);
    expect(await verified()).toEqual([]);
    expect(await env.DB.prepare("SELECT status, review_id, sentence_id, corrected FROM learner_attempts WHERE id = ?1").bind(id).first()).toEqual({ status: "pending", review_id: null, sentence_id: null, corrected: null });
    expect((await env.DB.prepare("SELECT count(*) AS n FROM reviews WHERE undone_at IS NOT NULL").first<{ n: number }>())!.n).toBe(1);
    expect((await decide({ id, action: "correct", corrected: "Kei hi ka.", note: "Add the ending." })).status).toBe(200);
    expect(await verified()).toMatchObject([{ paite: "Kei hi ka." }]);
  });
});

describe("mine and withdraw", () => {
  it("lists only your own, marks seen, withdraws only your own pending", async () => {
    const a = await learner(), b = await learner({ email: "b@example.org" });
    const one = await pending({ who: a }), two = await pending({ who: b, english: "Good morning." });
    await decide({ id: two.id, action: "correct", corrected: "Nang hi.", note: "Short and kind." });
    const j = await (await call("/api/try/mine", { headers: { Cookie: a.cookie } })).json<{ canEmail: boolean; items: { id: number }[] }>();
    expect(j.items.map((i) => i.id)).toEqual([one.id]); expect(j.canEmail).toBe(true);
    const k = await (await call("/api/try/mine", { headers: { Cookie: b.cookie } })).json<{ items: { status: string; corrected: string; note: string }[] }>();
    expect(k.items[0]).toMatchObject({ status: "corrected", corrected: "Nang hi.", note: "Short and kind." });
    expect((await env.DB.prepare("SELECT seen_at FROM learner_attempts WHERE id = ?1").bind(two.id).first<{ seen_at: number }>())!.seen_at).toBeGreaterThan(0);
    expect((await post(b.cookie, `/api/try/${one.id}/withdraw`, {})).status).toBe(404);
    expect((await post(b.cookie, `/api/try/${two.id}/withdraw`, {})).status).toBe(404);
    expect((await post(a.cookie, `/api/try/${one.id}/withdraw`, {})).status).toBe(200);
    expect((await (await rv("queue")).json<{ items: unknown[] }>()).items).toHaveLength(0);
  });
});

describe("email", () => {
  it("is sent once, only with email_me and a verified email", async () => {
    const yes = await pending({ emailMe: true }), no = await pending({ who: await learner({ email: "n@example.org" }) }), unver = await pending({ emailMe: true, who: await learner({ email: "u@example.org", verified: false }) });
    expect((await env.DB.prepare("SELECT email_me FROM learner_attempts WHERE id = ?1").bind(unver.id).first<{ email_me: number }>())!.email_me).toBe(0);
    for (const x of [yes, no, unver]) await decide({ id: x.id, action: "right" });
    expect(sent.map((m) => m.text)).toEqual(["A Paite speaker checked your sentence on Paite Daily:\nhttps://paite.lamkalabs.com/try#mine\n"]);
    await rv("undo", { id: yes.id });
    await decide({ id: yes.id, action: "right" });
    expect(sent).toHaveLength(1);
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
  it("has corrected and right attempts only, no names", async () => {
    const gh = github();
    expect(await exportAttempts(env, gh.fetcher)).toBeNull();
    const who = await learner();
    const a = await pending({ who }), b = await pending({ who, english: "Good morning.", attempt: "Nang ni." }), c = await pending({ who, english: "See you.", attempt: "Hoi." }), d = await pending({ who, english: "Thanks.", attempt: "Tha." });
    await decide({ id: a.id, action: "correct", corrected: "Kei hi ka.", note: "Add the ending." });
    await decide({ id: b.id, action: "right" });
    await decide({ id: c.id, action: "not_taken", note: "Too short to tell." });
    expect(await exportAttempts(env, gh.fetcher)).toEqual({ attempts: 2 });
    const out = new TextDecoder().decode(Uint8Array.from(atob(gh.files.get("learners/attempts.jsonl")!.content), (x) => x.charCodeAt(0)));
    const lines = out.trim().split("\n").map((l) => JSON.parse(l));
    expect(lines[0]).toMatchObject({ id: `attempt:${a.id}`, english: "I am a teacher.", attempt: "Kei hi.", corrected: "Kei hi ka.", note: "Add the ending.", status: "corrected" });
    expect(lines[1].status).toBe("correct");
    for (const t of ["Learner Person", "learner@example.org", "writer", "Tha."]) expect(out).not.toContain(t);
    expect(d.id).toBeGreaterThan(0);
    await rv("undo", { id: a.id });
    expect(await exportAttempts(env, gh.fetcher)).toEqual({ attempts: 1 });
    await runNightly(env, gh.fetcher);
  }, 30_000);
});

describe("page and links", () => {
  it("/try renders worker-first with dtop, preloads and the consent note; menus and nav carry it", async () => {
    const r = await call("/try");
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain(dtop("try"));
    expect(html).toContain("<h1>Mistakes welcome</h1>");
    expect(html).toContain('src="/try.js"');
    expect(html).toContain("Email me when it is checked");
    expect(html).toContain(TERMS.learnerAttempt);
    for (const f of ["youngserif-latin", "instrumentserif-italic-latin", "inter-latin"]) expect(html).toContain(`<link rel="preload" href="/fonts/${f}.woff2" as="font" type="font/woff2" crossorigin>`);
    expect(wrangler).toContain('"/elder","/elder/*","/try"');
    const h = dtop("");
    expect(/<div class="dtop-pop">[^]*?<\/div>/.exec(h)![0]).toContain('href="/try"');
    expect(/<nav class="dtop-sheet"[^]*?<\/nav>/.exec(h)![0]).toContain('<a href="/try"><b>Mistakes welcome<span class="dtop-new">New</span>');
    expect(nav).toContain('["/review/attempts", "Learner attempts"]');
    expect(await (await call("/say")).text()).toContain('href="/try"');
    expect(await (await call("/learn")).text()).toContain('href="/try"');
  });
  it("lists recent corrections without names", async () => {
    const { id } = await pending();
    await decide({ id, action: "correct", corrected: "Kei hi ka.", note: "Add the ending." });
    const t = await (await call("/api/try/recent")).text();
    expect(JSON.parse(t).items).toEqual([{ attempt: "Kei hi.", corrected: "Kei hi ka.", note: "Add the ending." }]);
  });
});
