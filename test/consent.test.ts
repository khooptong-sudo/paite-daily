import { env } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { TERMS } from "../src/consent";
import { addSentences, call, fakeDeps, NOW, PHONE_A, session } from "./helpers";
import migration from "../migrations/0059_consents.sql?raw";
import indexHtml from "../public/index.html?raw";
import stringsJs from "../public/strings.js?raw";
import writingsJs from "../public/writings.js?raw";
import writeJs from "../public/write/write.js?raw";

// Consent records (src/consent.ts, plans/031-consent-records.md).
const REV = "rev@example.org", OWNER = "owner@example.org", PW = "correct horse battery";
const deps = (who: string | null = REV) => fakeDeps({ verifyReviewer: async () => who });
const rows = (kind: string) => env.DB.prepare("SELECT * FROM consents WHERE kind = ?1 ORDER BY id").bind(kind).all<Record<string, string | number | null>>().then((r) => r.results);
const CLIP = new Uint8Array(4000).fill(7);
const webp = (n = 1000) => { const b = new Uint8Array(n).fill(1); b.set([..."RIFF"].map((c) => c.charCodeAt(0)), 0); b.set([..."WEBP"].map((c) => c.charCodeAt(0)), 8); return b; };
const mails: { to: string; text: string }[] = [];
const saved = env.ALERT_EMAIL;
afterEach(async () => { env.ALERT_EMAIL = saved; await env.DB.batch(["books", "dictionary_fixes", "proverb_answers"].map((t) => env.DB.prepare(`DELETE FROM ${t}`))); });

async function writer(email = "ada@example.org", name = "Ada Writer") {
  mails.length = 0;
  env.ALERT_EMAIL = { send: async (m: { to: string; text: string }) => { mails.push(m); return {}; } } as unknown as SendEmail;
  const post = (path: string, body: unknown, cookie?: string) => call(path, { method: "POST", headers: { "CF-Connecting-IP": "1.1.1.1", ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) }, deps());
  const cookie = ((await post("/write/api/signup", { email, name, password: PW, turnstileToken: "t" })).headers.get("Set-Cookie") ?? "").split(";")[0];
  await post("/write/api/verify", { token: mails.at(-1)!.text.match(/#verify=([0-9a-f]{64})/)![1] });
  return { cookie, post: (path: string, body: unknown) => post(path, body, cookie) };
}

describe("backfill", () => {
  it("makes one row per existing recording, answer, writing and book (and the three notice-less forms)", async () => {
    const [sid] = await addSentences("Water.");
    await env.DB.prepare("INSERT INTO answers (sentence_id, phone_id, paite, register, contributor_name) VALUES (?1, ?2, 'Tui', 'both', 'Ann')").bind(sid, PHONE_A).run();
    const rv = await env.DB.prepare("INSERT INTO reviews (sentence_id, reviewer_email, decision, final_paite) VALUES (?1, ?2, 'accept', 'Tui') RETURNING id").bind(sid, REV).first<{ id: number }>();
    await env.DB.prepare("INSERT INTO recordings (review_id, sentence_id, paite, phone_id, r2_key, mime, bytes, duration_ms, consent, created_at) VALUES (?1, ?2, 'Tui', ?3, 'k1', 'audio/webm', 9, 900, 'CC-BY-4.0', '2026-11-01 00:00:00')").bind(rv!.id, sid, PHONE_A).run();
    await env.DB.prepare("INSERT INTO word_recordings (slug, word, phone_id, r2_key, mime, bytes, duration_ms, consent) VALUES ('tui', 'Tui', ?1, 'k2', 'audio/webm', 9, 900, 'CC-BY-4.0')").bind(PHONE_A).run();
    const w = await env.DB.prepare("INSERT INTO writers (email, name, slug, created_at) VALUES ('a@example.org', 'Ada Writer', 'ada', ?1) RETURNING id").bind(NOW).first<{ id: number }>();
    await env.DB.prepare("INSERT INTO writings (writer_id, kind, title, body, lang, status, licence, agreed_at, created_at, updated_at) VALUES (?1, 'poem', 'T', 'b', 'pck', 'published', 'CC-BY-4.0', ?2, ?2, ?2)").bind(w!.id, NOW).run();
    await env.DB.prepare("INSERT INTO writings (writer_id, kind, title, body, lang, status, created_at, updated_at) VALUES (?1, 'poem', 'Draft', 'b', 'pck', 'draft', ?2, ?2)").bind(w!.id, NOW).run();
    await env.DB.prepare("INSERT INTO books (title, author, language, r2_key, size, pages, page_w, page_h, readable, downloadable, status, added_by, created_at, updated_at) VALUES ('B', 'Au', 'pck', 'k', 1, 1, 1, 1, 1, 0, 'ready', ?1, ?2, ?2)").bind(REV, NOW).run();
    await env.DB.prepare("INSERT INTO proverbs (paite, english, entered_from, status) VALUES ('p', 'e', 'pai2en', 'live')").run();
    await env.DB.prepare("INSERT INTO proverb_answers (proverb_id, paite, phone_id) VALUES (1, 'x', ?1)").bind(PHONE_A).run();
    await env.DB.prepare("INSERT INTO word_submissions (paite, english, phone_id) VALUES ('a', 'b', ?1)").bind(PHONE_A).run();
    await env.DB.prepare("INSERT INTO dictionary_fixes (entry, head, suggestion, phone_id, created_at) VALUES ('en|water', 'water', 'x y', ?1, ?2)").bind(PHONE_A, NOW).run();
    await env.DB.prepare("DELETE FROM consents").run();
    for (const stmt of migration.split("\n").filter((l) => l.startsWith("INSERT INTO consents"))) await env.DB.prepare(stmt).run();
    const n = async (k: string) => (await rows(k)).length;
    expect([await n("recording"), await n("word_recording"), await n("answer"), await n("writing"), await n("book"), await n("proverb_answer"), await n("word_submission"), await n("dictionary_fix")]).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
    expect((await rows("recording"))[0]).toMatchObject({ method: "backfill", who: "phone:" + PHONE_A, licence: "CC-BY-4.0", at: Date.parse("2026-11-01T00:00:00Z") });
    expect((await rows("writing"))[0]).toMatchObject({ who_name: "Ada Writer", at: NOW });
    expect((await rows("book"))[0]).toMatchObject({ licence: "permission", who: "reviewer:" + REV });
    expect((await rows("proverb_answer"))[0]).toMatchObject({ licence: "none-shown", terms: "Sent before a licence notice was shown on this form." });
  });
});

describe("a new item writes one consent row", () => {
  it("new sentence answer (notice)", async () => {
    const [sid] = await addSentences("Water.");
    expect((await call("/api/answer", { method: "POST", session: await session(PHONE_A), body: JSON.stringify({ sentenceId: sid, paite: "Tui", register: "both" }) })).status).toBe(200);
    const a = await env.DB.prepare("SELECT id FROM answers").first<{ id: number }>();
    expect(await rows("answer")).toMatchObject([{ item_id: String(a!.id), method: "notice", licence: "CC-BY-4.0", terms: TERMS.answer, who: "writer:9001", at: NOW }]);
  });

  it("sentence recording and word recording (checkbox)", async () => {
    const [sid] = await addSentences("Water.");
    await env.DB.prepare("INSERT INTO answers (sentence_id, phone_id, paite, register, status) VALUES (?1, ?2, 'Tui', 'both', 'accepted')").bind(sid, PHONE_A).run();
    const rv = await env.DB.prepare("INSERT INTO reviews (sentence_id, reviewer_email, decision, final_paite) VALUES (?1, ?2, 'accept', 'Tui') RETURNING id").bind(sid, REV).first<{ id: number }>();
    const s = await session(PHONE_A), h = { "content-type": "audio/webm", "X-Consent": "CC-BY-4.0", "X-Duration": "2500" };
    expect((await call(`/api/record?reviewId=${rv!.id}`, { method: "POST", session: s, body: CLIP, headers: h })).status).toBe(200);
    const r = await env.DB.prepare("SELECT id FROM recordings").first<{ id: number }>();
    expect(await rows("recording")).toMatchObject([{ item_id: String(r!.id), method: "checkbox", terms: TERMS.recording }]);
    expect((await call("/api/word-recordings?slug=tui&word=Tui", { method: "POST", session: s, body: CLIP, headers: h })).status).toBe(200);
    const wr = await env.DB.prepare("SELECT id FROM word_recordings").first<{ id: number }>();
    expect(await rows("word_recording")).toMatchObject([{ item_id: String(wr!.id), method: "checkbox", terms: TERMS.wordRecording }]);
    // a refused upload leaves no row
    expect((await call("/api/word-recordings?slug=tui&word=Tui", { method: "POST", session: s, body: CLIP, headers: { ...h, "X-Consent": "" } })).status).toBe(400);
    expect((await rows("word_recording")).length).toBe(1);
  });

  it("proverb answer, proverb pair, word submission, meaning, dictionary correction (notice, CC BY)", async () => {
    const s = await session(PHONE_A), post = (p: string, b: unknown) => call(p, { method: "POST", session: s, body: JSON.stringify(b) });
    const pv = await env.DB.prepare("INSERT INTO proverbs (english, entered_from, status) VALUES ('A rolling stone', 'en2pai', 'open') RETURNING id").first<{ id: number }>();
    expect((await post("/api/proverb/answer", { id: pv!.id, paite: "Lungte" , name: "Ann" })).status).toBe(200);
    expect((await post("/api/proverb/answer", { id: pv!.id, paite: "Lungte" })).status).toBe(200); // duplicate: no second row
    const pa = await env.DB.prepare("SELECT id FROM proverb_answers").first<{ id: number }>();
    expect(await rows("proverb_answer")).toMatchObject([{ item_id: String(pa!.id), who: "writer:9001", who_name: "Test Writer", method: "notice", licence: "CC-BY-4.0", terms: TERMS.notice }]);
    expect((await post("/api/proverb/submit", { paite: "Kha khat", english: "One bitter" })).status).toBe(200);
    expect((await rows("proverb")).length).toBe(1);
    expect((await post("/api/word", { paite: "Zuau", english: "Liar" })).status).toBe(200);
    expect((await post("/api/word", { paite: "Zuau", english: "Liar" })).status).toBe(200);
    const g = await env.DB.prepare("INSERT INTO glossary (paite, english) VALUES ('Lung', 'heart') RETURNING id").first<{ id: number }>();
    expect((await post("/api/word/meaning", { id: g!.id, english: "Mind" })).status).toBe(200);
    const ws = await env.DB.prepare("SELECT id FROM word_submissions ORDER BY id").all<{ id: number }>();
    expect((await rows("word_submission")).map((r) => r.item_id)).toEqual(ws.results.map((r) => String(r.id)));
    expect(ws.results.length).toBe(2);
    expect((await post("/api/dictionary/fix", { entry: "en|water", suggestion: "Tui | noun\nTuisik | noun", name: "Bo" })).status).toBe(200);
    const df = await env.DB.prepare("SELECT id FROM dictionary_fixes ORDER BY id DESC").first<{ id: number }>();
    expect(await rows("dictionary_fix")).toMatchObject([{ item_id: String(df!.id), who_name: "Test Writer", method: "notice", terms: TERMS.notice }]);
  });

  it("writing: the writer's checkbox, then a comment and a piece picture", async () => {
    const w = await writer();
    const id = (await (await w.post("/write/api/piece/save", { kind: "poem", title: "My Song", body: "line", lang: "pck" })).json<{ id: number }>()).id;
    expect((await w.post("/write/api/piece/submit", { id, agree: true })).status).toBe(200);
    expect(await rows("writing")).toMatchObject([{ item_id: String(id), method: "checkbox", licence: "CC-BY-4.0", terms: "I wrote this, and I agree to share it under CC BY 4.0.", who_name: "Ada Writer" }]);
    expect((await call("/review/api/writings/decide", { method: "POST", body: JSON.stringify({ id, decision: "approve" }) }, deps())).status).toBe(200);
    const slug = (await env.DB.prepare("SELECT slug FROM writings").first<{ slug: string }>())!.slug;
    expect((await w.post("/api/writings/comment", { slug, body: "Lovely" })).status).toBe(200);
    expect(await rows("comment")).toMatchObject([{ method: "notice", licence: "public-comment", terms: "Your comment is public." }]);
    const up = await call("/write/api/img", { method: "POST", headers: { "content-type": "image/webp", Cookie: w.cookie }, body: webp() }, deps());
    const { id: img } = await up.json<{ id: string }>();
    expect(await rows("piece_image")).toMatchObject([{ item_id: img, method: "notice", terms: TERMS.pieceImage }]);
    // taking the piece down at the writer's request withdraws the agreement
    expect((await w.post("/write/api/piece/withdraw", { id })).status).toBe(200);
    expect((await rows("writing"))[0]).toMatchObject({ withdrawn_reason: "Withdrawn by the writer" });
    expect((await rows("writing"))[0].withdrawn_at).not.toBeNull();
  });

  it("avatar needs the checkbox; removing the photo withdraws the agreement", async () => {
    const w = await writer();
    const up = (h: Record<string, string> = {}) => call("/write/api/avatar", { method: "POST", headers: { "content-type": "image/webp", Cookie: w.cookie, ...h }, body: webp() }, deps());
    expect(await (await up()).json()).toMatchObject({ error: "consent_required" });
    expect((await up()).status).toBe(400);
    expect((await rows("avatar")).length).toBe(0);
    expect((await up({ "X-Consent": "photo" })).status).toBe(200);
    const key = (await env.DB.prepare("SELECT avatar_key FROM writers").first<{ avatar_key: string }>())!.avatar_key;
    expect(await rows("avatar")).toMatchObject([{ item_id: key, method: "checkbox", licence: "permission:show-on-page", terms: TERMS.avatar, withdrawn_at: null }]);
    expect((await w.post("/write/api/avatar/delete", {})).status).toBe(200);
    expect((await rows("avatar"))[0]).toMatchObject({ withdrawn_at: expect.any(Number), withdrawn_reason: "Removed by the writer" });
  });
});

describe("reviewer-added work needs How did the author agree?", () => {
  const rpost = (p: string, b: unknown, who: string | null = REV) => call(p, { method: "POST", body: JSON.stringify(b) }, deps(who));

  it("Laibu book upload", async () => {
    const b = { title: "Tanglai", author: "A. Writer", language: "pck", readable: true, download: true, cc: true, pages: 3, pageW: 792, pageH: 612, size: 3000 };
    expect(await (await rpost("/review/api/books/start", b)).json()).toEqual({ error: "evidence_required" });
    expect((await rpost("/review/api/books/start", { ...b, evidence: "  " })).status).toBe(400);
    expect((await env.DB.prepare("SELECT count(*) AS n FROM books").first<{ n: number }>())!.n).toBe(0);
    const ok = await rpost("/review/api/books/start", { ...b, evidence: "WhatsApp from the author, 3 Dec 2026" });
    expect(ok.status).toBe(200);
    const { id, sourceId } = await ok.json<{ id: number; sourceId: number }>();
    expect(await rows("book")).toMatchObject([{ item_id: String(id), method: "reviewer", licence: "CC-BY-4.0", evidence: "WhatsApp from the author, 3 Dec 2026", recorded_by: REV, who_name: "A. Writer" }]);
    const src = await env.WIKI.prepare("SELECT rights_note FROM kb_sources WHERE id = ?1").bind(sourceId).first<{ rights_note: string }>();
    expect(src!.rights_note).toContain("WhatsApp from the author, 3 Dec 2026");
  });

  it("a writing a reviewer publishes from a source", async () => {
    const sid = await env.WIKI.prepare("INSERT INTO kb_sources (kind, title, author, language, rights, trust, status, added_by, created_at, updated_at) VALUES ('article', 'T', 'Pu A', 'pck', 'permission', 2, 'approved', ?1, ?2, ?2) RETURNING id").bind(REV, NOW).first<{ id: number }>();
    await env.WIKI.prepare("INSERT INTO kb_chunks (source_id, ordinal, text, sha256) VALUES (?1, 1, 'Body.', 'x')").bind(sid!.id).run();
    const b = { sourceId: sid!.id, authorName: "Some Author", title: "T", body: "Body.", kind: "article", lang: "pck" };
    expect(await (await rpost("/review/api/writings/from-source", b, OWNER)).json()).toMatchObject({ error: "evidence_required" });
    expect((await env.DB.prepare("SELECT (SELECT count(*) FROM writings) + (SELECT count(*) FROM writers) AS n").first<{ n: number }>())!.n).toBe(0);
    const ok = await rpost("/review/api/writings/from-source", { ...b, evidence: "Email from the author, 1 Dec 2026" }, OWNER);
    expect(ok.status).toBe(200);
    const { id } = await ok.json<{ id: number }>();
    expect(await rows("writing")).toMatchObject([{ item_id: String(id), method: "reviewer", licence: "permission", evidence: "Email from the author, 1 Dec 2026", recorded_by: OWNER, who_name: "Some Author" }]);
  });

  it("a wiki source with Permission rights", async () => {
    const s = { kind: "article", title: "Letter", language: "pck", rights: "permission" };
    expect(await (await rpost("/review/api/wiki/source", s)).json()).toEqual({ error: "evidence_required" });
    expect((await rpost("/review/api/wiki/source", { ...s, rights: "open" })).status).toBe(200); // other rights need no note
    const ok = await rpost("/review/api/wiki/source", { ...s, rightsNote: "WhatsApp from the author, 3 Dec 2026" });
    expect(ok.status).toBe(200);
    const { id } = await ok.json<{ id: number }>();
    expect((await env.WIKI.prepare("SELECT rights_note FROM kb_sources WHERE id = ?1").bind(id).first<{ rights_note: string }>())!.rights_note).toBe("WhatsApp from the author, 3 Dec 2026");
  });
});

describe("owner view", () => {
  async function signIn(email: string): Promise<string> {
    const token = "a".repeat(63) + (email === OWNER ? "1" : "2");
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)))].map((b) => b.toString(16).padStart(2, "0")).join("");
    await env.DB.prepare("INSERT INTO admin_links (token_hash, email, expires_at) VALUES (?1, ?2, ?3)").bind(hash, email, NOW + 60_000).run();
    const r = await call("/admin/api/password/set", { method: "POST", headers: { "X-Admin": "1", Origin: "https://paite.lamkalabs.com" }, body: JSON.stringify({ token, password: "correct horse" }) });
    return r.headers.get("Set-Cookie")!.split(";")[0];
  }
  it("lists and exports for the owner only", async () => {
    await env.DB.prepare("INSERT INTO consents (kind, item_id, who, who_name, licence, terms, method, at) VALUES ('book', '7', 'reviewer:x@y.z', '=Evil, \"Name\"', 'permission', 't', 'reviewer', ?1), ('answer', '9', 'phone:p', 'Ann', 'CC-BY-4.0', 't', 'notice', ?1)").bind(NOW).run();
    const owner = await signIn(OWNER);
    const list = (q = "") => call(`/admin/api/consents?q=${encodeURIComponent(q)}`, { headers: { Cookie: owner } }).then((r) => r.json<{ consents: { kind: string; who: string }[] }>());
    expect((await list()).consents.map((c) => c.kind)).toEqual(["answer", "book"]);
    expect((await list("book 7")).consents).toMatchObject([{ kind: "book", who: "reviewer:x@y.z" }]);
    expect((await list("ann")).consents.map((c) => c.kind)).toEqual(["answer"]);
    const csv = await call("/admin/api/consents.csv", { headers: { Cookie: owner } });
    expect(csv.headers.get("content-type")).toContain("text/csv");
    const text = await csv.text();
    expect(text.split("\r\n")[0]).toBe("id,kind,item_id,who,who_name,licence,terms,method,evidence,recorded_by,at,withdrawn_at,withdrawn_reason");
    expect(text).toContain('"\'=Evil, ""Name"""');
    // a non-owner admin, and someone not signed in, are refused
    await call("/admin/api/admins/add", { method: "POST", headers: { "X-Admin": "1", Origin: "https://paite.lamkalabs.com", Cookie: owner }, body: JSON.stringify({ email: "helper@example.org" }) });
    const helper = await signIn("helper@example.org");
    expect((await call("/admin/api/consents", { headers: { Cookie: helper } })).status).toBe(403);
    expect((await call("/admin/api/consents.csv", { headers: { Cookie: helper } })).status).toBe(403);
    expect((await call("/admin/api/consents")).status).toBe(401);
  });
});

describe("the pages say what the server stores", () => {
  it("the same words on the static pages and the dictionary page", async () => {
    expect(stringsJs).toContain(TERMS.answer);
    expect(indexHtml).toContain(TERMS.recording);
    expect(indexHtml.split(TERMS.notice).length - 1).toBe(3); // saying, meaning, word
    expect(writingsJs).toContain(TERMS.comment);
    expect(writeJs).toContain(TERMS.avatar);
    expect(writeJs).toContain(TERMS.pieceImage);
    const html = await (await call("/dictionary/tui", {}, fakeDeps())).text();
    expect(html).toContain(TERMS.wordRecording);
    expect(html).toContain(TERMS.notice);
    expect(await (await call("/about", {}, fakeDeps())).text()).toContain("We keep a record of every agreement: who agreed, to what, and when.");
  });
});
