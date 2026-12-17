import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { call, fakeDeps, NOW } from "./helpers";
import { dtop } from "../src/dtop";
import { parseLyrics } from "../src/songs";
import { renderCollections, loadCollections } from "../src/collections";
import { sha256 } from "../src/login";
import { signSession } from "../src/session";
import { TERMS } from "../src/consent";
import wrangler from "../wrangler.jsonc?raw";

const REV = "rev@example.org";
const rev = fakeDeps({ verifyReviewer: async () => REV });
const stranger = fakeDeps({ verifyReviewer: async () => "nobody@example.org" });

const review = (path: string, body?: unknown, d = rev) =>
  call("/review/api/songs" + path, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }, d);

async function writer(name = "Ada Writer", email = "ada@example.org") {
  const w = await env.DB.prepare("INSERT INTO writers (email, name, slug, created_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (email) DO UPDATE SET name = name RETURNING id").bind(email, name, name.toLowerCase().replace(/\W+/g, "-"), NOW).first<{ id: number }>();
  const token = (w!.id.toString(16).padStart(2, "0")).repeat(32).slice(0, 64);
  await env.DB.prepare("INSERT OR IGNORE INTO writer_sessions (token_hash, writer_id, created_at, expires_at) VALUES (?1, ?2, ?3, ?4)").bind(await sha256(token), w!.id, NOW, NOW + 3_600_000).run();
  return { id: w!.id, cookie: `__Host-paite_writer=${token}` };
}
const write = (cookie: string | null, path: string, body?: unknown) =>
  call("/write/api/songs" + path, { headers: cookie ? { Cookie: cookie } : {}, ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }) });

const LYRICS = "Chorus:\nLord, ka Pasian\nNa hong\n\nKa lungdam\nNa hong\n\n";
const form = (o: Record<string, unknown> = {}) => ({ title: "Pasian Lungdam", title_en: "Thank God", singer: "Choir", rights_holder: "The Choir", rights_evidence: "WhatsApp, 1 Dec 2026", lyrics: LYRICS, ...o });
async function addSong(o: Record<string, unknown> = {}) {
  const r = await review("", form(o));
  expect(r.status).toBe(200);
  return r.json<{ id: number; slug: string; lines: number }>();
}
const line = (id: number, n: number, decision = "approve", extra: Record<string, unknown> = {}) => review(`/${id}/line`, { n, decision, ...extra });
/** Approve line n using the pending suggestion on it (what a reviewer's "Use this" does). */
async function use(id: number, n: number, extra: Record<string, unknown> = {}) {
  const q = await env.DB.prepare("SELECT q.id FROM song_suggestions q JOIN song_lines l ON l.id = q.line_id WHERE l.song_id = ?1 AND l.n = ?2 AND q.status = 'pending' ORDER BY q.id DESC").bind(id, n).first<{ id: number }>();
  return line(id, n, "approve", { use: q!.id, ...extra });
}
async function publish(o: Record<string, unknown> = {}) {
  const s = await addSong(o), w = await writer();
  await write(w.cookie, `/${s.id}/lines`, { agree: true, lines: [1, 2, 3, 4].map((n) => ({ n, english: `English ${n}` })) });
  for (let n = 1; n <= 4; n++) await use(s.id, n);
  expect((await review(`/${s.id}/publish`, {})).status).toBe(200);
  return s;
}

describe("parser", () => {
  it("splits parts on blank lines and uses labels as part names", () => {
    expect(parseLyrics("Chorus\na\nb\n\nVerse 2\nc\n\nChang 1\nd\n\n1.\ne\n\nSakkik:\nf")).toEqual([
      { part: "Chorus", lines: ["a", "b"] }, { part: "Verse 2", lines: ["c"] }, { part: "Chang 1", lines: ["d"] }, { part: "1", lines: ["e"] }, { part: "Sakkik", lines: ["f"] },
    ]);
  });
  it("numbers unlabelled parts, trims and drops empty lines", () => {
    expect(parseLyrics("  one  \n\n   \ntwo   two\r\n\r\n\r\n\r\nthree\n\n")).toEqual([
      { part: "Verse 1", lines: ["one"] }, { part: "Verse 2", lines: ["two two"] }, { part: "Verse 3", lines: ["three"] },
    ]);
  });
});

describe("adding a song", () => {
  it("needs a reviewer", async () => {
    expect((await review("", form(), fakeDeps())).status).toBe(401);
    expect((await review("", form(), stranger)).status).toBe(403);
  });
  it("needs rights holder and evidence", async () => {
    expect((await review("", form({ rights_holder: "" }))).status).toBe(400);
    const r = await review("", form({ rights_evidence: " " }));
    expect(r.status).toBe(400);
    expect((await r.json<{ error: string }>()).error).toBe("rights_required");
    expect((await env.DB.prepare("SELECT COUNT(*) AS c FROM songs").first<{ c: number }>())!.c).toBe(0);
  });
  it("refuses a link that is not http(s)", async () => {
    expect((await review("", form({ link: "javascript:alert(1)" }))).status).toBe(400);
    expect((await review("", form({ link: "https://youtu.be/x" }))).status).toBe(200);
  });
  it("parses the lyrics, writes the consent row and picks the licence", async () => {
    const a = await addSong();
    expect(a.lines).toBe(4);
    const song = (await env.DB.prepare("SELECT * FROM songs WHERE id = ?1").bind(a.id).first<Record<string, unknown>>())!;
    const c = (await env.DB.prepare("SELECT * FROM consents WHERE kind = 'song' AND item_id = ?1").bind(String(a.id)).first<Record<string, unknown>>())!;
    expect(song.consent_id).toBe(c.id);
    expect(c).toMatchObject({ who: "rights:The Choir", who_name: "The Choir", licence: "permission:read-online", method: "reviewer", evidence: "WhatsApp, 1 Dec 2026", recorded_by: REV });
    const b = await addSong({ title: "Open One", open_data: true });
    expect((await env.DB.prepare("SELECT licence FROM consents WHERE kind = 'song' AND item_id = ?1").bind(String(b.id)).first<{ licence: string }>())!.licence).toBe("CC-BY-4.0");
    const l = await env.DB.prepare("SELECT part, n, paite FROM song_lines WHERE song_id = ?1 ORDER BY n").bind(a.id).all();
    expect(l.results.map((x) => [x.part, x.n, x.paite])).toEqual([["Chorus", 1, "Lord, ka Pasian"], ["Chorus", 2, "Na hong"], ["Verse 1", 3, "Ka lungdam"], ["Verse 1", 4, "Na hong"]]);
  });
  it("previews the parts", async () => {
    const r = await review("/preview", { lyrics: LYRICS });
    expect((await r.json<{ parts: unknown[] }>()).parts).toHaveLength(2);
  });
});

describe("translating", () => {
  it("needs a writer session and the agreement, once", async () => {
    const s = await addSong(), w = await writer();
    expect((await write(null, "")).status).toBe(401);
    expect((await write(null, `/${s.id}/lines`, { lines: [{ n: 1, english: "x" }] })).status).toBe(401);
    const noAgree = await write(w.cookie, `/${s.id}/lines`, { lines: [{ n: 1, english: "Lord, my God" }] });
    expect(noAgree.status).toBe(403);
    expect((await write(w.cookie, `/${s.id}/lines`, { agree: true, lines: [{ n: 1, english: "Lord, my God" }] })).status).toBe(200);
    expect((await write(w.cookie, `/${s.id}/lines`, { lines: [{ n: 2, english: "You came" }] })).status).toBe(200);
    const c = await env.DB.prepare("SELECT * FROM consents WHERE kind = 'song_translation'").all<Record<string, unknown>>();
    expect(c.results).toHaveLength(1);
    expect(c.results[0]).toMatchObject({ item_id: String(w.id), who: `writer:${w.id}`, terms: TERMS.songTranslation, method: "checkbox", licence: "CC-BY-4.0" });
    const got = await (await write(w.cookie, `/${s.id}`)).json<{ lines: { n: number; english: string; status: string }[]; agreed: boolean }>();
    expect(got.agreed).toBe(true);
    expect(got.lines[0]).toMatchObject({ english: "Lord, my God", status: "open" });
    expect(got.lines[2].english).toBeNull();
  });
  it("a writer's save creates a suggestion, not an approved line", async () => {
    const s = await addSong(), w = await writer();
    await write(w.cookie, `/${s.id}/lines`, { agree: true, lines: [{ n: 1, english: "Lord" }] });
    await write(w.cookie, `/${s.id}/lines`, { lines: [{ n: 1, english: "Lord, again" }] });
    expect((await env.DB.prepare("SELECT english, status FROM song_lines WHERE song_id = ?1 AND n = 1").bind(s.id).first())).toMatchObject({ english: null, status: "open" });
    const q = (await env.DB.prepare("SELECT english, writer_id, status FROM song_suggestions WHERE song_id = ?1").bind(s.id).all()).results;
    expect(q).toEqual([{ english: "Lord, again", writer_id: w.id, status: "pending" }]);
  });
  it("lists songs with counts", async () => {
    const s = await addSong(), w = await writer();
    await write(w.cookie, `/${s.id}/lines`, { agree: true, lines: [{ n: 1, english: "a" }] });
    const r = await (await write(w.cookie, "")).json<{ songs: { lines: number; open: number; translated: number; approved: number }[] }>();
    expect(r.songs[0]).toMatchObject({ lines: 4, open: 4, translated: 0, approved: 0 });
  });
  it("cannot overwrite an approved line, and limits the length", async () => {
    const s = await addSong(), w = await writer();
    await write(w.cookie, `/${s.id}/lines`, { agree: true, lines: [{ n: 1, english: "First" }] });
    await use(s.id, 1);
    const r = await (await write(w.cookie, `/${s.id}/lines`, { lines: [{ n: 1, english: "Changed" }, { n: 2, english: "Second" }] })).json<{ saved: number; skipped: number }>();
    expect(r).toMatchObject({ saved: 1, skipped: 1 });
    expect((await env.DB.prepare("SELECT english FROM song_lines WHERE song_id = ?1 AND n = 1").bind(s.id).first<{ english: string }>())!.english).toBe("First");
    expect((await write(w.cookie, `/${s.id}/lines`, { lines: [{ n: 3, english: "x".repeat(301) }] })).status).toBe(400);
    expect((await write(w.cookie, `/${s.id}/lines`, { lines: [{ n: 3, english: "x".repeat(300) }] })).status).toBe(200);
  });
});

describe("reviewing", () => {
  it("approves, edits and sends back", async () => {
    const s = await addSong(), w = await writer();
    await write(w.cookie, `/${s.id}/lines`, { agree: true, lines: [{ n: 1, english: "Lrod" }, { n: 2, english: "Bad" }] });
    expect((await use(s.id, 1, { english: "Lord", paite: "Lord, ka Pasian!" })).status).toBe(200);
    expect((await line(s.id, 2, "return", { note: "Please try again", english: "Bad" })).status).toBe(200);
    const r = await (await review(`/${s.id}`)).json<{ lines: { english: string; paite: string; status: string; review_note: string | null; reviewed_by: string | null }[] }>();
    expect(r.lines[0]).toMatchObject({ english: "Lord", paite: "Lord, ka Pasian!", status: "approved", reviewed_by: REV });
    expect(r.lines[1]).toMatchObject({ status: "open", review_note: "Please try again" });
    expect((await line(s.id, 3)).status).toBe(400); // no English to approve
  });
  it("refuses to publish until every line is approved", async () => {
    const s = await addSong(), w = await writer();
    await write(w.cookie, `/${s.id}/lines`, { agree: true, lines: [1, 2, 3, 4].map((n) => ({ n, english: "e" + n })) });
    for (const n of [1, 2, 3]) await use(s.id, n);
    expect((await review(`/${s.id}/publish`, {})).status).toBe(409);
    await use(s.id, 4);
    expect((await review(`/${s.id}/publish`, {})).status).toBe(200);
    expect((await env.DB.prepare("SELECT status, published_at FROM songs WHERE id = ?1").bind(s.id).first<{ status: string; published_at: number }>())).toMatchObject({ status: "published", published_at: NOW });
  });
  it("edits credits but not rights once published", async () => {
    const s = await publish();
    expect((await review(`/${s.id}/meta`, { singer: "New Choir", title_en: "Thanks" })).status).toBe(200);
    expect((await env.DB.prepare("SELECT singer FROM songs WHERE id = ?1").bind(s.id).first<{ singer: string }>())!.singer).toBe("New Choir");
    expect((await review(`/${s.id}/meta`, { rights_holder: "Someone else" })).status).toBe(409);
    expect((await review(`/${s.id}/meta`, { link: "ftp://x" })).status).toBe(400);
  });
  it("changes rights before publishing with a fresh consent row", async () => {
    const s = await addSong();
    expect((await review(`/${s.id}/meta`, { open_data: true })).status).toBe(200);
    const rows = (await env.DB.prepare("SELECT licence, withdrawn_at FROM consents WHERE kind = 'song' AND item_id = ?1 ORDER BY id").bind(String(s.id)).all()).results;
    expect(rows.map((r) => r.licence)).toEqual(["permission:read-online", "CC-BY-4.0"]);
    expect(rows[0].withdrawn_at).toBe(NOW);
    const song = await env.DB.prepare("SELECT consent_id, open_data FROM songs WHERE id = ?1").bind(s.id).first<{ consent_id: number; open_data: number }>();
    expect(song!.open_data).toBe(1);
    expect(song!.consent_id).toBe((await env.DB.prepare("SELECT id FROM consents WHERE kind = 'song' AND item_id = ?1 AND withdrawn_at IS NULL").bind(String(s.id)).first<{ id: number }>())!.id);
  });
  it("withdraws: leaves /la and the consent row is withdrawn", async () => {
    const s = await publish();
    expect((await call(`/la/${s.slug}`)).status).toBe(200);
    expect((await review(`/${s.id}/withdraw`, {})).status).toBe(200);
    expect((await call(`/la/${s.slug}`)).status).toBe(404);
    expect(await (await call("/la")).text()).not.toContain("Pasian Lungdam");
    expect((await env.DB.prepare("SELECT withdrawn_at FROM consents WHERE kind = 'song' AND item_id = ?1").bind(String(s.id)).first<{ withdrawn_at: number }>())!.withdrawn_at).toBe(NOW);
  });
});

const API = (b: unknown, session: string | null, account?: string | false) => call("/api/song/suggest", { method: "POST", headers: session ? { "X-Session": session } : {}, body: JSON.stringify(b), account });
const sess = (phone = "11111111-1111-4111-8111-111111111111") => signSession(phone, NOW + 86_400_000, "test-session-secret");
const pending = async (id: number) => (await env.DB.prepare("SELECT l.n, q.english, q.phone_id, q.contributor_name, q.status FROM song_suggestions q JOIN song_lines l ON l.id = q.line_id WHERE q.song_id = ?1 ORDER BY q.id").bind(id).all()).results;

describe("public suggestions", () => {
  it("needs a session", async () => {
    const s = await addSong();
    expect((await API({ song: s.slug, lines: [{ n: 1, english: "x" }] }, null)).status).toBe(401);
  });
  it("saves, replaces its own pending one, writes consent once and back-fills the name", async () => {
    const s = await addSong(), tk = await sess();
    expect(await (await API({ song: s.slug, lines: [{ n: 1, english: "  First  " }, { n: 2, english: " " }, { n: 99, english: "none" }] }, tk)).json()).toEqual({ ok: true, saved: 1 });
    await API({ song: s.slug, lines: [{ n: 1, english: "Second" }, { n: 2, english: "Other" }] }, tk);
    expect((await pending(s.id)).map((r) => [r.n, r.english, r.status])).toEqual([[1, "Second", "pending"], [2, "Other", "pending"]]);
    expect((await env.DB.prepare("SELECT COUNT(*) AS c FROM song_suggestions WHERE status = 'pending'").first<{ c: number }>())!.c).toBe(2);
    const c = (await env.DB.prepare("SELECT * FROM consents WHERE kind = 'song_translation'").all<Record<string, unknown>>()).results;
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ who: "writer:9001", who_name: "Test Writer", item_id: "9001", terms: TERMS.songTranslation, method: "notice", licence: "CC-BY-4.0" });
    expect((await env.DB.prepare("SELECT contributor_name, writer_id, phone_id FROM song_suggestions").all()).results.every((r) => r.contributor_name === "Test Writer" && r.writer_id === 9001 && r.phone_id === "11111111-1111-4111-8111-111111111111")).toBe(true);
  });
  it("needs an account: 401 sign_in, nothing stored", async () => {
    const s = await addSong(), tk = await sess();
    const r = await API({ song: s.slug, lines: [{ n: 1, english: "x" }] }, tk, false);
    expect(r.status).toBe(401);
    expect(await r.json()).toMatchObject({ error: "sign_in" });
    expect((await pending(s.id)).length).toBe(0);
  });
  it("refuses closed songs, approved lines and long text", async () => {
    const s = await addSong(), tk = await sess();
    expect((await API({ song: s.slug, lines: [{ n: 1, english: "x".repeat(301) }] }, tk)).status).toBe(400);
    expect((await API({ song: s.slug, lines: Array.from({ length: 61 }, (_, i) => ({ n: i + 1, english: "x" })) }, tk)).status).toBe(400);
    await line(s.id, 1, "approve", { english: "Done" });
    expect(await (await API({ song: s.slug, lines: [{ n: 1, english: "Again" }] }, tk)).json()).toEqual({ ok: true, saved: 0 });
    await env.DB.prepare("UPDATE songs SET status = 'published' WHERE id = ?1").bind(s.id).run();
    expect((await API({ song: s.slug, lines: [{ n: 2, english: "x" }] }, tk)).status).toBe(409);
    await env.DB.prepare("UPDATE songs SET status = 'withdrawn' WHERE id = ?1").bind(s.id).run();
    expect((await API({ song: s.slug, lines: [{ n: 2, english: "x" }] }, tk)).status).toBe(409);
  });
  it("/la/translate redirects 301 to /la", async () => {
    const r = await call("/la/translate", { redirect: "manual" });
    expect(r.status).toBe(301);
    expect(r.headers.get("location")).toBe("/la");
  });
  it("/la/translate/<slug> shows the credits, escaped", async () => {
    const s = await addSong({ lyricist: "<i>L</i>", composer: "C. Comp", year: 1999, source: "<u>Album</u>", link: "https://youtu.be/x" });
    const html = await (await call(`/la/translate/${s.slug}`)).text();
    expect(html).toContain("Lyrics: &lt;i&gt;L&lt;/i&gt;");
    expect(html).toContain("Music: C. Comp");
    expect(html).toContain("Singer: Choir");
    expect(html).toContain("Year: 1999");
    expect(html).toContain("From: &lt;u&gt;Album&lt;/u&gt;");
    expect(html).toContain('href="https://youtu.be/x" target="_blank" rel="noopener noreferrer"');
    expect(html).not.toContain("<i>L</i>");
  });
  it("/la/translate/<slug> shows boxes, hides closed songs, escapes text", async () => {
    const s = await addSong({ title: "<b>T</b>", lyrics: "<script>x</script> a\nb" });
    await line(s.id, 2, "approve", { english: "Approved <i>one</i>" });
    const html = await (await call(`/la/translate/${s.slug}`)).text();
    expect(html).toContain('<meta name="robots" content="noindex">');
    expect(html).toContain(TERMS.songTranslation);
    expect(html).toContain('lang="pck"');
    expect(html).toContain("Approved &lt;i&gt;one&lt;/i&gt;");
    expect(html.match(/<textarea/g)).toHaveLength(1);
    expect(html).not.toContain("<b>T</b>");
    expect(html).not.toContain("<script>x");
    await env.DB.prepare("UPDATE songs SET status = 'published' WHERE id = ?1").bind(s.id).run();
    expect((await call(`/la/translate/${s.slug}`)).status).toBe(404);
    await env.DB.prepare("UPDATE songs SET status = 'withdrawn' WHERE id = ?1").bind(s.id).run();
    expect((await call(`/la/translate/${s.slug}`)).status).toBe(404);
  });
  it("no song takes the slug translate, and the sitemap leaves the translate pages out", async () => {
    const s = await addSong({ title: "Translate" });
    expect(s.slug).not.toBe("translate");
    expect(await (await call("/sitemap-pages.xml")).text()).not.toContain("/la/translate");
  });
});

describe("reviewing suggestions", () => {
  it("use (with an edit) sets english and credit, others become not_used", async () => {
    const s = await addSong(), a = await sess("11111111-1111-4111-8111-111111111111"), b = await sess("22222222-2222-4222-8222-222222222222");
    const pau = await writer("Pau", "pau@example.org");
    await API({ song: s.slug, lines: [{ n: 1, english: "Lrod" }] }, a, pau.cookie);
    await API({ song: s.slug, lines: [{ n: 1, english: "Lord B" }] }, b);
    const r = await (await review(`/${s.id}`)).json<{ lines: { suggestions: { id: number; english: string; name: string | null }[] }[] }>();
    expect(r.lines[0].suggestions.map((q) => q.name)).toEqual(["Pau", "Test Writer"]);
    expect((await review("")).status).toBe(200);
    expect(((await (await review("")).json<{ songs: { pending: number }[] }>()).songs[0].pending)).toBe(2);
    expect((await line(s.id, 1, "approve", { use: r.lines[0].suggestions[0].id, english: "Lord" })).status).toBe(200);
    expect(await env.DB.prepare("SELECT english, status, translator_name, translator_id FROM song_lines WHERE song_id = ?1 AND n = 1").bind(s.id).first()).toMatchObject({ english: "Lord", status: "approved", translator_name: null, translator_id: pau.id });
    expect((await pending(s.id)).map((q) => q.status)).toEqual(["used", "not_used"]);
  });
  it("not this one", async () => {
    const s = await addSong();
    await API({ song: s.slug, lines: [{ n: 1, english: "Nope" }] }, await sess());
    const q = (await env.DB.prepare("SELECT id FROM song_suggestions").first<{ id: number }>())!;
    expect((await review(`/${s.id}/suggestion`, { id: q.id, decision: "not_used" })).status).toBe(200);
    expect((await pending(s.id))[0].status).toBe("not_used");
    expect((await review(`/${s.id}/suggestion`, { id: q.id, decision: "not_used" })).status).toBe(404);
  });
  it("refuses a reviewer's own suggestion, but not the owner", async () => {
    const s = await addSong(), phone = "33333333-3333-4333-8333-333333333333";
    await env.DB.prepare("INSERT INTO reviewer_phones (phone_id, reviewer_email) VALUES (?1, ?2)").bind(phone, REV).run();
    await API({ song: s.slug, lines: [{ n: 1, english: "Mine" }] }, await sess(phone));
    const r = await use(s.id, 1);
    expect(r.status).toBe(409);
    expect((await r.json<{ error: string }>()).error).toBe("own_submission");
    expect((await env.DB.prepare("SELECT status FROM song_lines WHERE song_id = ?1 AND n = 1").bind(s.id).first<{ status: string }>())!.status).toBe("open");
  });
  it("credits public names, and 'and others' for unnamed ones", async () => {
    const s = await addSong();
    await API({ song: s.slug, lines: [{ n: 1, english: "One" }, { n: 2, english: "Two" }] }, await sess(), (await writer("Pau Named", "pn@example.org")).cookie);
    // Suggestions sent before sign-in was needed have a phone and no name.
    for (const n of [3, 4]) await env.DB.prepare("INSERT INTO song_suggestions (song_id, line_id, english, phone_id, created_at) SELECT song_id, id, 'Old', '44444444-4444-4444-8444-444444444444', 1 FROM song_lines WHERE song_id = ?1 AND n = ?2").bind(s.id, n).run();
    await use(s.id, 1); await use(s.id, 2); await use(s.id, 3);
    await review(`/${s.id}/line`, { n: 4, decision: "approve", english: "Four" });
    await env.DB.prepare("UPDATE songs SET status = 'published' WHERE id = ?1").bind(s.id).run();
    expect(await (await call(`/la/${s.slug}`)).text()).toContain("Translated by Pau Named and others; checked");
  });
});

describe("public pages", () => {
  it("/la lists published and translating songs in groups, not withdrawn", async () => {
    await publish({ title: "Published One" });
    await addSong({ title: "Still Translating" });
    const w = await addSong({ title: "Gone Song" });
    await env.DB.prepare("UPDATE songs SET status = 'withdrawn' WHERE id = ?1").bind(w.id).run();
    const html = await (await call("/la")).text();
    expect(html).toContain('href="/la/published-one"');
    expect(html).toContain('href="/la/translate/still-translating"');
    expect(html).toContain("Help translate");
    expect(html).toContain("4 lines still need English");
    expect(html).not.toContain("Gone Song");
    expect(html).not.toContain('href="/la/translate"');
  });
  it("/la/<slug> is 404 for an unpublished song", async () => {
    const s = await addSong();
    expect((await call(`/la/${s.slug}`)).status).toBe(404);
  });
  it("shows approved English only, credits and the licence line", async () => {
    const s = await addSong({ lyricist: "A. Poet", link: "https://youtu.be/abc" }), w = await writer("Zed Translator", "z@example.org");
    await write(w.cookie, `/${s.id}/lines`, { agree: true, lines: [1, 2, 3, 4].map((n) => ({ n, english: `Eng ${n}` })) });
    for (const n of [1, 2, 3]) await use(s.id, n);
    await review(`/${s.id}/line`, { n: 4, decision: "approve", english: "Eng 4" });
    await env.DB.prepare("UPDATE song_lines SET status = 'translated', english = 'Unchecked line' WHERE song_id = ?1 AND n = 4").bind(s.id).run();
    await env.DB.prepare("UPDATE songs SET status = 'published' WHERE id = ?1").bind(s.id).run();
    const html = await (await call(`/la/${s.slug}`)).text();
    expect(html).toContain("Eng 1");
    expect(html).not.toContain("Unchecked line");
    expect(html).toContain('lang="pck"');
    expect(html).toContain("Translated by Zed Translator");
    expect(html).toContain("Lyrics: A. Poet");
    expect(html).toContain('href="https://youtu.be/abc" target="_blank"');
    expect(html).toContain("Lyrics shown with permission of The Choir. Not for reuse.");
    await env.DB.prepare("UPDATE songs SET open_data = 1 WHERE id = ?1").bind(s.id).run();
    expect(await (await call(`/la/${s.slug}`)).text()).toContain("shared under CC BY 4.0");
  });
  it("escapes all text", async () => {
    const s = await addSong({ title: "<b>T</b>", singer: "<i>S</i>", rights_holder: "<u>H</u>", lyrics: "<script>alert(1)</script> a&b" });
    const w = await writer();
    await write(w.cookie, `/${s.id}/lines`, { agree: true, lines: [{ n: 1, english: "<img src=x onerror=1>" }] });
    await use(s.id, 1);
    await env.DB.prepare("UPDATE songs SET status = 'published' WHERE id = ?1").bind(s.id).run();
    for (const html of [await (await call("/la")).text(), await (await call(`/la/${s.slug}`)).text()]) {
      expect(html).not.toContain("<b>T</b>");
      expect(html).not.toContain("<script>alert");
      expect(html).not.toContain("<img src=x");
      expect(html).not.toContain("<i>S</i>");
      expect(html).not.toContain("<u>H</u>");
    }
    expect(await (await call(`/la/${s.slug}`)).text()).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });
  it("puts published songs in the sitemap", async () => {
    const s = await publish();
    const xml = await (await call("/sitemap-pages.xml")).text();
    expect(xml).toContain("/la</loc>");
    expect(xml).toContain(`/la/${s.slug}</loc>`);
  });
});

describe("dataset export", () => {
  it("has only approved lines of published open_data songs", async () => {
    await publish({ title: "Open Song", open_data: true });
    await publish({ title: "Closed Song" });
    const draft = await addSong({ title: "Draft Open", open_data: true });
    await env.DB.prepare("UPDATE song_lines SET english = 'x', status = 'approved' WHERE song_id = ?1").bind(draft.id).run();
    const f = Object.fromEntries(renderCollections(await loadCollections(env)).map((x) => [x.path, x]));
    const rows = f["songs/songs.jsonl"].content.trim().split("\n").map((l) => JSON.parse(l));
    expect(rows).toHaveLength(4);
    expect(rows.every((r) => r.title === "Open Song" && r.licence === "CC-BY-4.0")).toBe(true);
    expect(rows[0]).toMatchObject({ song: "open-song", part: "Chorus", n: 1, paite: "Lord, ka Pasian", english: "English 1", translator: "Ada Writer", singer: "Choir" });
    expect(f["songs/songs.jsonl"].content).not.toContain("Closed Song");
    expect(f["songs/README.md"].content).toContain("open-song");
    expect(f["songs/README.md"].content).not.toContain("closed-song");
  });
});

describe("navigation", () => {
  it("dtop links /la and marks it current", () => {
    expect(dtop("")).toContain('href="/la"');
    expect(dtop("la")).toContain('<a href="/la" aria-current="page">');
  });
  it("the worker serves /la first", () => {
    expect(wrangler).toMatch(/"run_worker_first":[^\]]*"\/la"[^\]]*"\/la\/\*"/);
  });
});
