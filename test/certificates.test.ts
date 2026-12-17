import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import wrangler from "../wrangler.jsonc?raw";
import { clearCountCache, COUNT_SQL, countFor, MILESTONES, nameSize, newCode, nextMilestone, parseCode, reached, showCode } from "../src/certificates";
import { addSentences, call, fakeDeps, makeAccount, NOW } from "./helpers";

const REV = "rev@example.org";
const rev = fakeDeps({ verifyReviewer: async () => REV });
beforeEach(() => clearCountCache());
const post = (path: string, who: { cookie: string } | null, body: unknown = {}) => call(path, { method: "POST", body: JSON.stringify(body), headers: who ? { Cookie: who.cookie } : {}, account: false });
const get = (path: string, who?: { cookie: string }) => call(path, { headers: who ? { Cookie: who.cookie } : {}, account: false });
let k = 0;
const sentences = async (writer: number, n: number, undone = false) => {
  for (let i = 0; i < n; i++) {
    const [sid] = await addSentences(`Cert line ${++k}`);
    const a = await env.DB.prepare("INSERT INTO answers (sentence_id, phone_id, paite, register, status, writer_id) VALUES (?1, 'p', 'x', 'both', 'accepted', ?2) RETURNING id").bind(sid, writer).first<{ id: number }>();
    await env.DB.prepare("INSERT INTO reviews (sentence_id, reviewer_email, decision, accepted_answer_id, final_paite, undone_at) VALUES (?1, 'r', 'accept', ?2, 'x', ?3)").bind(sid, a!.id, undone ? "2027-01-01 00:00:00" : null).run();
  }
};
const words = (writer: number, n: number, status = "approved") => env.DB.batch(Array.from({ length: n }, () => env.DB.prepare("INSERT INTO word_submissions (paite, english, phone_id, status, writer_id) VALUES ('a', 'b', 'p', ?1, ?2)").bind(status, writer)));
const wordClips = (writer: number, n: number) => env.DB.batch(Array.from({ length: n }, () => env.DB.prepare("INSERT INTO word_recordings (slug, word, phone_id, r2_key, mime, bytes, duration_ms, consent, status, writer_id) VALUES ('w', 'w', 'p', ?1, 'audio/webm', 1, 1, 'c', 'accepted', ?2)").bind(`wc${++k}`, writer)));
const issue = (who: { cookie: string }, kind: string, milestone: number) => post("/api/certificates/issue", who, { kind, milestone });
const makeReviewer = async (name = "Rev Person") => {
  await env.DB.prepare("INSERT OR IGNORE INTO reviewers (email, name, added_by) VALUES (?1, 'Rev', 'o')").bind(REV).run();
  return makeAccount({ name, email: REV });
};

describe("certificates: milestones and counts", () => {
  it("milestones per kind", () => {
    expect(reached("contributor", 49)).toEqual([10]);
    expect(reached("contributor", 1000)).toEqual([10, 50, 100, 500, 1000]);
    expect(reached("voice", 5)).toEqual([]);
    expect(reached("reviewer", 99)).toEqual([]);
    expect(reached("reviewer", 500)).toEqual([100, 500]);
    expect(nextMilestone("contributor", 38)).toBe(50);
    expect(nextMilestone("reviewer", 5000)).toBeNull();
    expect(MILESTONES.reviewer).toEqual([100, 500, 1000, 5000]);
  });

  it("counts verified sentences plus approved words, and accepted recordings; leaves out undone and pending", async () => {
    const a = await makeAccount({ name: "Count Me" }), other = await makeAccount({ name: "Other" });
    await sentences(a.id, 3); await sentences(a.id, 2, true); await sentences(other.id, 4);
    await words(a.id, 2); await words(a.id, 5, "pending"); await wordClips(a.id, 4);
    expect(await countFor(env, a.id, ["contributor", "voice", "reviewer"], NOW)).toEqual({ contributor: 5, voice: 4, reviewer: 0 });
  });

  it("caches a person's counts for a minute", async () => {
    const a = await makeAccount({ name: "Cache" });
    await sentences(a.id, 1);
    expect((await countFor(env, a.id, ["contributor"], NOW)).contributor).toBe(1);
    await sentences(a.id, 1);
    expect((await countFor(env, a.id, ["contributor"], NOW + 30_000)).contributor).toBe(1);
    expect((await countFor(env, a.id, ["contributor"], NOW + 61_000)).contributor).toBe(2);
  });

  it("count queries use indexes (no table scans)", async () => {
    for (const q of Object.values(COUNT_SQL).flat()) {
      const plan = (await env.DB.prepare(`EXPLAIN QUERY PLAN ${q}`).bind(q.includes("reviewer_email") ? "x@y.z" : 1).all<{ detail: string }>()).results.map((r) => r.detail).join("\n");
      expect(plan).not.toMatch(/SCAN (answers|reviews|word_submissions|recordings|word_recordings)\b/);
      expect(plan).toMatch(/USING (COVERING )?INDEX/);
    }
    const one = (await env.DB.prepare("EXPLAIN QUERY PLAN SELECT id, code FROM certificates WHERE code = ?1").bind("A").all<{ detail: string }>()).results.map((r) => r.detail).join("\n");
    expect(one).toMatch(/SEARCH certificates USING (COVERING )?INDEX/);
  });
});

describe("certificates: codes", () => {
  it("are 10 characters from an alphabet with no 0, O, 1 or I, and unique", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 500; i++) { const c = newCode(); expect(c).toMatch(/^[A-HJ-NP-Z2-9]{10}$/); seen.add(c); }
    expect(seen.size).toBe(500);
    expect(showCode("ABCDEFGHJK")).toBe("ABCDE-FGHJK");
    expect(parseCode("abcde-fghjk")).toBe("ABCDEFGHJK");
    expect(parseCode("ABCDE-FGHJ0")).toBeNull();
    expect(parseCode("short")).toBeNull();
    expect(parseCode("%E0%A4%A")).toBeNull();
  });
});

describe("certificates: issue", () => {
  it("issues an earned milestone with the frozen name and count, and a repeat returns the same one", async () => {
    const a = await makeAccount({ name: "Mang Test" });
    await env.DB.prepare("UPDATE writers SET honorific = 'Pu' WHERE id = ?1").bind(a.id).run();
    await sentences(a.id, 7); await words(a.id, 5);
    const r = await issue(a, "contributor", 10);
    expect(r.status).toBe(200);
    const j = (await r.json()) as any;
    expect(j.code).toMatch(/^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$/);
    const row = await env.DB.prepare("SELECT * FROM certificates WHERE writer_id = ?1").bind(a.id).first<any>();
    expect(row).toMatchObject({ kind: "contributor", milestone: 10, count: 12, name: "Pu Mang Test", revoked_at: null });
    await env.DB.prepare("UPDATE writers SET name = 'Renamed' WHERE id = ?1").bind(a.id).run();
    await sentences(a.id, 3);
    const again = (await (await issue(a, "contributor", 10)).json()) as any;
    expect(again.code).toBe(j.code);
    expect((await env.DB.prepare("SELECT count(*) AS n FROM certificates WHERE writer_id = ?1").bind(a.id).first<any>()).n).toBe(1);
    expect((await env.DB.prepare("SELECT name, count FROM certificates WHERE writer_id = ?1").bind(a.id).first<any>())).toEqual({ name: "Pu Mang Test", count: 12 });
  });

  it("refuses an unearned milestone, a bad kind or milestone, and a signed-out person", async () => {
    const a = await makeAccount({ name: "Few" });
    await sentences(a.id, 4);
    expect((await issue(a, "contributor", 10)).status).toBe(409);
    expect((await issue(a, "contributor", 11)).status).toBe(400);
    expect((await issue(a, "nope", 10)).status).toBe(400);
    expect((await issue(a, "voice", 10)).status).toBe(409);
    expect((await post("/api/certificates/issue", null, { kind: "contributor", milestone: 10 })).status).toBe(401);
    expect((await call("/api/certificates/issue", { method: "POST", body: JSON.stringify({ kind: "contributor", milestone: 10 }), headers: { Cookie: a.cookie, Origin: "https://evil.example" }, account: false })).status).toBe(403);
  });

  it("only issues for the signed-in person: another person's work does not count", async () => {
    const a = await makeAccount({ name: "Worker" }), b = await makeAccount({ name: "Bystander" });
    await sentences(a.id, 10);
    expect((await issue(b, "contributor", 10)).status).toBe(409);
    expect((await issue(a, "contributor", 10)).status).toBe(200);
  });

  it("reviewer certificates are only for active reviewers, counted from reviews not undone", async () => {
    const plain = await makeAccount({ name: "Plain", email: "plain@example.org" });
    expect((await issue(plain, "reviewer", 100)).status).toBe(403);
    const r = await makeReviewer();
    expect((await issue(r, "reviewer", 100)).status).toBe(409);
    const [sid] = await addSentences("Rev work");
    await env.DB.batch(Array.from({ length: 100 }, (_, i) => env.DB.prepare("INSERT INTO reviews (sentence_id, reviewer_email, decision, final_paite, undone_at) VALUES (?1, ?2, 'reject', 'x', ?3)").bind(sid, i === 0 ? REV.toUpperCase() : REV, i === 1 ? "2027-01-01 00:00:00" : null)));
    expect((await issue(r, "reviewer", 100)).status).toBe(409); // one undone
    await env.DB.prepare("INSERT INTO reviews (sentence_id, reviewer_email, decision, final_paite) VALUES (?1, ?2, 'reject', 'x')").bind(sid, REV).run();
    expect((await issue(r, "reviewer", 100)).status).toBe(200);
    expect((await env.DB.prepare("SELECT count FROM certificates WHERE writer_id = ?1").bind(r.id).first<any>()).count).toBe(100);
    await env.DB.prepare("UPDATE reviewers SET removed_at = '2027-01-02' WHERE email = ?1").bind(REV).run();
    expect((await issue(r, "reviewer", 500)).status).toBe(403);
  });
});

describe("certificates: pages", () => {
  const issued = async (name = "Page Person", kind: "contributor" | "voice" = "contributor") => {
    const a = await makeAccount({ name });
    if (kind === "voice") await wordClips(a.id, 10); else await sentences(a.id, 10);
    const j = (await (await issue(a, kind, 10)).json()) as any;
    return { a, code: j.code as string };
  };

  it("/certificates: signed out shows a sign-in card; signed in shows progress and Issue, noindex, preloads", async () => {
    const out = await (await get("/certificates")).text();
    expect(out).toContain("Sign in to see your certificates.");
    expect(out).toContain('<meta name="robots" content="noindex">');
    const a = await makeAccount({ name: "Progress" });
    await sentences(a.id, 12);
    const r = await get("/certificates", a);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const html = await r.text();
    expect(html).toContain("<h1>Certificates</h1>");
    expect(html).toContain("Every certificate counts only work a Paite speaker has checked.");
    expect(html).toContain("<b>12</b> of 50");
    expect(html).toContain('class="ln-b ln-go ct-issue" data-kind="contributor" data-m="10"');
    expect(html).not.toContain("Recordings");
    expect(html).not.toContain("Reviewing");
    for (const f of ["youngserif-latin", "instrumentserif-italic-latin", "inter-latin"]) expect(html).toContain(`<link rel="preload" href="/fonts/${f}.woff2" as="font" type="font/woff2" crossorigin>`);
    const j = (await (await issue(a, "contributor", 10)).json()) as any;
    const after = await (await get("/certificates", a)).text();
    expect(after).toContain(`href="/certificates/${j.code}"`);
    expect(after).not.toContain('data-m="10"');
  });

  it("a reviewer sees the reviewing block; others never do", async () => {
    const r = await makeReviewer("Rev Page");
    expect(await (await get("/certificates", r)).text()).not.toContain("Reviewing"); // 0 reviews so far
    const [sid] = await addSentences("Rev page");
    await env.DB.prepare("INSERT INTO reviews (sentence_id, reviewer_email, decision, final_paite) VALUES (?1, ?2, 'reject', 'x')").bind(sid, REV).run();
    clearCountCache();
    expect(await (await get("/certificates", r)).text()).toContain("<h2>Reviewing</h2>");
  });

  it("the certificate sheet: print CSS, buttons, kind text, English only", async () => {
    const { code } = await issued("Sheet Person");
    const r = await get(`/certificates/${code}`);
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain('<meta name="robots" content="noindex">');
    expect(html).toContain("Certificate of Contribution");
    expect(html).toContain("This certifies that");
    expect(html).toContain("Sheet Person");
    expect(html).toContain("for 10 Paite sentences and words, each checked by a Paite speaker");
    expect(html).toContain("Print or save as PDF");
    expect(html).toContain("Copy check link");
    expect(html).toContain(`paite.lamkalabs.com/verify/<b class="cert-code">${code}</b>`);
    expect(html).toContain("Paite Daily is a free, open record of the Paite language, built by the Paite community.");
    expect(html).toContain('<script src="/certificates.js">');
    const css = await (await call("/certificates.css")).text();
    expect(css).toContain("@page{size:A4 landscape;margin:0}");
    expect(css).toContain("print-color-adjust:exact");
    expect(css).toContain("4.71cqw");
    expect(await (await get(`/certificates/${(await issued("Voice P", "voice")).code}`)).text()).toContain("for 10 recordings of spoken Paite, each checked by a Paite speaker");
  });

  it("a 60-character name steps the font size down and stays on the sheet", async () => {
    const long = "Abcdefghij Klmnopqrst Uvwxyzabcd Efghijklmn Opqrstuvwx Yzabcdefg".slice(0, 60);
    expect(long).toHaveLength(60);
    const { code } = await issued(long);
    const html = await (await get(`/certificates/${code}`)).text();
    const size = Number(/class="cert-name" style="font-size:([\d.]+)cqw"/.exec(html)![1]);
    expect(size).toBeLessThan(nameSize("Short Name"));
    expect(size).toBe(3.2);
    expect(html).toContain(long);
    expect(nameSize("x".repeat(22))).toBeGreaterThan(nameSize("x".repeat(23)));
  });

  it("/verify: real, withdrawn, unknown (404), and the code box", async () => {
    const { code } = await issued("Verify Person");
    const real = await get(`/verify/${code}`);
    expect(real.status).toBe(200);
    expect(real.headers.get("cache-control")).toBe("public, max-age=300");
    const html = await real.text();
    expect(html).toContain("This certificate is real.");
    expect(html).toContain("Verify Person");
    expect(html).toContain("Certificate of Contribution");
    expect(html).toContain('<meta name="robots" content="noindex">');
    expect((await get(`/verify/${code.toLowerCase().replace("-", "")}`)).status).toBe(200);
    const none = await get("/verify/ABCDE-FGHJK");
    expect(none.status).toBe(404);
    expect(await none.text()).toContain("No certificate has this code.");
    expect((await get("/verify/not-a-code")).status).toBe(404);
    expect((await get("/certificates/ABCDE-FGHJK")).status).toBe(404);
    const box = await get("/verify");
    expect(box.status).toBe(200);
    expect(await box.text()).toContain('name="code"');
    const go = await get(`/verify?code=${code.toLowerCase()}`);
    expect(go.status).toBe(302);
    expect(go.headers.get("location")).toBe(`/verify/${code}`);
  });

  it("revoke and undo: reviewers only; a withdrawn certificate says so", async () => {
    const { code } = await issued("Withdraw Person");
    const path = (a: string) => `/review/api/certificates/${code}/${a}`;
    expect((await call(path("revoke"), { method: "POST", body: JSON.stringify({ note: "x" }) })).status).toBe(401);
    expect((await call(path("revoke"), { method: "POST", body: JSON.stringify({ note: "A name that breaks the rules" }) }, rev)).status).toBe(200);
    const row = await env.DB.prepare("SELECT revoked_at, revoked_by, revoked_note FROM certificates WHERE code = ?1").bind(code.replace("-", "")).first<any>();
    expect(row.revoked_by).toBe(REV);
    expect(row.revoked_note).toBe("A name that breaks the rules");
    expect(row.revoked_at).toBeGreaterThan(0);
    const v = await (await get(`/verify/${code}`)).text();
    expect(v).toContain("This certificate was withdrawn on");
    expect(v).not.toContain("This certificate is real.");
    const sheetHtml = await (await get(`/certificates/${code}`)).text();
    expect(sheetHtml).toContain('class="cert-stamp">Withdrawn<');
    expect((await call(path("undo"), { method: "POST", body: "{}" }, rev)).status).toBe(200);
    expect(await (await get(`/verify/${code}`)).text()).toContain("This certificate is real.");
    expect((await call("/review/api/certificates/ABCDE-FGHJK/revoke", { method: "POST", body: "{}" }, rev)).status).toBe(404);
  });

  it("the review page's Certificates card: look up (reviewer only), withdraw, then restore", async () => {
    const { code } = await issued("Card Person");
    const look = (c: string, d?: ReturnType<typeof fakeDeps>) => call(`/review/api/certificates/${c}`, {}, d);
    expect((await look(code)).status).toBe(401);
    const one = (await (await look(code.toLowerCase(), rev)).json()) as any;
    expect(one).toMatchObject({ code, kind: "contributor", name: "Card Person", milestone: 10, revoked_at: null, revoked_note: null });
    expect(one.issued_at).toBeGreaterThan(0);
    expect((await look("ABCDE-FGHJK", rev)).status).toBe(404);
    const act = (a: string, note?: string) => call(`/review/api/certificates/${one.code}/${a}`, { method: "POST", body: JSON.stringify({ note }) }, rev);
    expect((await act("revoke", "Not a real name")).status).toBe(200);
    const gone = (await (await look(code, rev)).json()) as any;
    expect(gone.revoked_at).toBeGreaterThan(0); expect(gone.revoked_note).toBe("Not a real name");
    expect((await act("undo")).status).toBe(200);
    expect(((await (await look(code, rev)).json()) as any).revoked_at).toBeNull();
    const html = ((await import("../public/review/index.html?raw")).default as string) + ((await import("../public/review/index-page.js?raw")).default as string);
    expect(html).toContain('id="cert-form"'); expect(html).toContain("Look up"); expect(html).toContain("Withdraw"); expect(html).toContain("Restore");
  });

  it("is worker-first and linked from /learn", async () => {
    expect(wrangler).toContain('"/certificates","/certificates/*","/verify","/verify/*"');
    expect(await (await call("/learn")).text()).toContain('<a href="/certificates">Your certificates</a>');
  });
});
