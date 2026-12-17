import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/index";
import { exportEntities, addFact, createEntity, decideEdit, editEntity, setEntityStatus } from "../src/kbentity";
import { setStatus } from "../src/kbarticle";
import { sha256Hex } from "../src/kb";
import { plainMarks, renderMarks } from "../src/marks";
import { fakeDeps, NOW } from "./helpers";

const on = { ...env, WIKI_PUBLIC: "1" };
const A = { email: "rev@example.org", owner: false };
const B = { email: "second@example.org", owner: false };
const OWNER = { email: "owner@example.org", owner: true };
const get = (path: string, e: any = on) => createApp(fakeDeps())(new Request(`https://paite.lamkalabs.com${path}`), e);
const api = (path: string, body?: unknown, who = "rev@example.org") => createApp(fakeDeps({ verifyReviewer: async () => who }))(
  new Request(`https://paite.lamkalabs.com/review/api/wiki${path}`, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), env);

async function passage(rights = "open", text = "Lamka was founded in 1900.") {
  const s = await env.WIKI.prepare("INSERT INTO kb_sources (kind, title, url, rights, trust, status, added_by, created_at, updated_at) VALUES ('book', 'Old map', 'https://example.org/b', ?1, 2, 'approved', 'x', 1, 1) RETURNING id").bind(rights).first<{ id: number }>();
  const c = await env.WIKI.prepare("INSERT INTO kb_chunks (source_id, ordinal, locator, text, sha256) VALUES (?1, 1, 'p. 4', ?2, ?3) RETURNING id").bind(s!.id, text, await sha256Hex(text)).first<{ id: number }>();
  return { source: s!.id, chunk: c!.id, sha: await sha256Hex(text) };
}
async function live(type: string, name: string, extra: Record<string, unknown> = {}) {
  const id = ((await createEntity(env, { type, name, ...extra }, A, NOW)) as { id: number }).id;
  await setEntityStatus(env, id, "submit", A, NOW);
  expect(await setEntityStatus(env, id, "publish", B, NOW)).toEqual({ ok: true });
  return id;
}
async function article(slug: string, text: string, title = "Some article") {
  const p = await passage();
  const a = await env.WIKI.prepare("INSERT INTO kb_articles (slug, title, status, created_by, created_at, updated_at) VALUES (?1, ?2, 'pending', 'creator@example.org', 1, 1) RETURNING id").bind(slug, title).first<{ id: number }>();
  const r = await env.WIKI.prepare("INSERT INTO kb_article_revs (article_id, body, cited, author, created_at) VALUES (?1, ?2, ?3, 'creator@example.org', 1) RETURNING id")
    .bind(a!.id, JSON.stringify([{ type: "text", text, cites: [p.chunk] }]), JSON.stringify([[p.chunk, p.sha]])).first<{ id: number }>();
  await env.WIKI.prepare("UPDATE kb_articles SET rev_id = ?2 WHERE id = ?1").bind(a!.id, r!.id).run();
  await env.WIKI.prepare("INSERT INTO kb_article_signs (article_id, rev_id, email, name, role, statement, signed_at) VALUES (?1, ?2, 's@example.org', 'S', 'author', 'ok', 1)").bind(a!.id, r!.id).run();
  expect(await setStatus(env, a!.id, "publish", A, NOW)).toEqual({ ok: true });
  return a!.id;
}
async function oral(extra: Record<string, unknown>) {
  const r = { speaker_name: "Pu Thang", show_name: 1, clan: null, village: null, consent_choice: "open", status: "accepted", ...extra };
  const x = await env.DB.prepare("INSERT INTO oral_recordings (writer_id, interviewer, speaker_name, show_name, clan, village, recorded_at, consent_choice, status, created_at) VALUES (1, 'Ada', ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?5) RETURNING id")
    .bind(r.speaker_name, r.show_name, r.clan, r.village, NOW, r.consent_choice, r.status).first<{ id: number }>();
  return x!.id;
}

describe("[[…]] links (build B)", () => {
  const res = (type: string | null, name: string) => (name.toLowerCase() === "lamka" ? "/wiki/place/lamka" : null);
  it("links a published name, leaves others as plain text, escapes HTML, honours the label", () => {
    expect(renderMarks("Go to [[Lamka]] and [[Nowhere]].", { block: false, links: res })).toBe('Go to <a href="/wiki/place/lamka">Lamka</a> and Nowhere.');
    expect(renderMarks("[[place:Lamka|the town]]", { block: false, links: res })).toBe('<a href="/wiki/place/lamka">the town</a>');
    expect(renderMarks("[[<b>x</b>]] [[Lamka|<i>]]", { block: false, links: res })).toBe('&lt;b&gt;x&lt;/b&gt; <a href="/wiki/place/lamka">&lt;i&gt;</a>');
  });
  it("renders plain text without a resolver, in blocks and in plainMarks", () => {
    expect(renderMarks("See [[clan:Beh|the Beh]].", { block: true })).toBe("<p>See the Beh.</p>");
    expect(plainMarks("See [[Lamka]] now")).toBe("See Lamka now");
  });

  it("an article links published entities only; ambiguous bare names stay plain and are listed", async () => {
    await live("place", "Lamka");
    await live("clan", "Beh");
    const dr = ((await createEntity(env, { type: "place", name: "Draftville" }, A, NOW)) as { id: number }).id;
    await live("place", "Tedim");
    await live("person", "Tedim", { living: false });
    const id = await article("town", "From [[Lamka]], the [[clan:Beh|Beh clan]], [[Draftville]], [[Tedim]] and [[person:Tedim]] <b>.");
    expect(dr).toBeGreaterThan(0);
    const html = await (await get("/wiki/town")).text();
    expect(html).toContain('<a href="/wiki/place/lamka">Lamka</a>');
    expect(html).toContain('<a href="/wiki/clan/beh">Beh clan</a>');
    expect(html).toContain("Draftville,");
    expect(html).not.toContain("/wiki/place/draftville");
    expect(html).toContain('<a href="/wiki/person/tedim">Tedim</a>');
    expect(html).not.toContain("[[");
    const list = await (await api("/entities")).json<{ ambiguous: { name: string }[] }>();
    expect(list.ambiguous.map((a) => a.name)).toEqual(["tedim"]);
    const rows = await env.WIKI.prepare("SELECT type, name FROM kb_links WHERE article_id = ?1 ORDER BY name").bind(id).all();
    expect(rows.results).toEqual([{ type: "clan", name: "beh" }, { type: null, name: "draftville" }, { type: null, name: "lamka" }, { type: null, name: "tedim" }, { type: "person", name: "tedim" }]);
  });

  it("What links here lists articles, other entities' facts and oral recordings", async () => {
    const lamka = await live("place", "Lamka", { altNames: ["Churachandpur"] });
    const beh = await live("clan", "Beh");
    await article("town", "Visit [[Churachandpur]].", "Town");
    await article("other", "Nothing here.", "Other");
    const p = await passage();
    expect(await addFact(env, { entityId: beh, prop: "origin_place", valueEntityId: lamka, chunkId: p.chunk }, A, NOW)).toHaveProperty("id");
    const ok = await oral({ village: "lamka", clan: "Beh" });
    await oral({ village: "Lamka", consent_choice: "archive" });
    await oral({ village: "Lamka", status: "pending" });
    const html = await (await get("/wiki/place/lamka")).text();
    expect(html).toContain("What links here");
    expect(html).toContain('<a href="/wiki/town">Town</a>');
    expect(html).not.toContain('href="/wiki/other"');
    expect(html).toContain('<a href="/wiki/clan/beh">Beh</a>');
    expect(html).toContain(`/oral/${ok}`);
    expect(html.match(/\/oral\/\d+/g)).toHaveLength(1);
    const clanPage = await (await get("/wiki/clan/beh")).text();
    expect(clanPage).toContain(`/oral/${ok}`);
    expect(await (await get("/wiki/person/none")).status).toBe(404);
  });

  it("the /oral page links clan and village; the clan only when the name is shown", async () => {
    await live("place", "Lamka");
    await live("clan", "Beh");
    const shown = await oral({ village: "Lamka", clan: "Beh" });
    const hidden = await oral({ village: "Lamka", clan: "Beh", show_name: 0 });
    const a = await (await get(`/oral/${shown}`)).text();
    expect(a).toContain('<a href="/wiki/place/lamka">Lamka</a>');
    expect(a).toContain('<a href="/wiki/clan/beh">Beh</a>');
    const b = await (await get(`/oral/${hidden}`)).text();
    expect(b).toContain('<a href="/wiki/place/lamka">Lamka</a>');
    expect(b).not.toContain("Beh");
    expect(await (await get(`/oral/${shown}`, env)).text()).not.toContain("/wiki/place/lamka");
  });

  it("the sitemap adds published articles, published entities and public oral pages, not drafts", async () => {
    await live("place", "Lamka");
    await createEntity(env, { type: "place", name: "Draftville" }, A, NOW);
    await article("town", "Hello.");
    await env.WIKI.prepare("INSERT INTO kb_articles (slug, title, status, created_by, created_at, updated_at) VALUES ('hidden', 'H', 'draft', 'x', 1, 1)").run();
    const open = await oral({}), arch = await oral({ consent_choice: "archive" }), wait = await oral({ status: "pending" });
    const xml = (await (await get("/sitemap-pages.xml")).text()) + (await (await get("/sitemap-wiki.xml")).text());
    expect(xml).toContain("/wiki/town</loc>");
    expect(xml).toContain("/wiki/place/lamka</loc>");
    expect(xml).toContain(`/oral/${open}</loc>`);
    for (const bad of ["hidden", "draftville", `/oral/${arch}<`, `/oral/${wait}<`]) expect(xml).not.toContain(bad);
  });

  it("the nightly export has only published entities and their live facts; open quotes only", async () => {
    const lamka = await live("place", "Lamka");
    await createEntity(env, { type: "place", name: "Draftville" }, A, NOW);
    const open = await passage("open", "Lamka was founded in 1900."), idx = await passage("index-only", "Secret words.");
    const f1 = (await addFact(env, { entityId: lamka, prop: "founded", year: 1900, chunkId: open.chunk }, A, NOW)) as { id: number };
    await addFact(env, { entityId: lamka, prop: "also_called", text: "Lam", chunkId: idx.chunk }, A, NOW);
    await addFact(env, { entityId: lamka, prop: "founded", year: 1800, chunkId: open.chunk }, A, NOW);
    await env.WIKI.prepare("UPDATE kb_statements SET removed_at = 1 WHERE value_year = 1800").run();
    expect(f1.id).toBeGreaterThan(0);
    const files = new Map<string, { content: string; sha: string }>();
    const fetcher = (async (u: string, init?: RequestInit) => {
      const path = u.split("/contents/")[1].split("?")[0];
      if (!init || !init.method) return files.has(path) ? Response.json(files.get(path)) : new Response("no", { status: 404 });
      files.set(path, { content: JSON.parse(init.body as string).content, sha: "s" });
      return new Response("{}", { status: 201 });
    }) as typeof fetch;
    expect(await exportEntities(env, fetcher)).toEqual({ entities: 1 });
    const lines = new TextDecoder().decode(Uint8Array.from(atob(files.get("wiki/entities.jsonl")!.content), (c) => c.charCodeAt(0))).trim().split("\n").map((l) => JSON.parse(l));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ type: "place", name: "Lamka", licence: "CC-BY-4.0" });
    expect(lines[0].facts).toHaveLength(2);
    expect(lines[0].facts.find((f: any) => f.prop === "founded")).toMatchObject({ value: { year: 1900 }, quote: "Lamka was founded in 1900.", passage: expect.stringMatching(/^PW-P-/) });
    expect(lines[0].facts.find((f: any) => f.prop === "also_called").quote).toBeNull();
    expect(JSON.stringify(lines)).not.toContain("Draftville");
    expect(await exportEntities(env, fetcher)).toBeNull();
  });
});

describe("editing an entity", () => {
  it("a draft is edited directly; the slug stays; history is kept", async () => {
    const id = ((await createEntity(env, { type: "place", name: "Lamka", altNames: ["Churachandpur"], summary: "Old." }, A, NOW)) as { id: number }).id;
    expect(await editEntity(env, { id, name: "Lamka Town", altNames: ["Churachandpur"], summary: "New." }, B, NOW + 1)).toEqual({ ok: true, pending: false });
    const e = await env.WIKI.prepare("SELECT name, slug, alt_names, summary FROM kb_entities WHERE id = ?1").bind(id).first<any>();
    expect(e).toMatchObject({ name: "Lamka Town", slug: "lamka", summary: "New." });
    expect(JSON.parse(e.alt_names)).toEqual(["Churachandpur", "Lamka"]);
    const h = await env.WIKI.prepare("SELECT name, summary, changed_by, approved_by FROM kb_entity_history WHERE entity_id = ?1").bind(id).all();
    expect(h.results).toEqual([{ name: "Lamka", summary: "Old.", changed_by: "second@example.org", approved_by: null }]);
    expect(await editEntity(env, { id, name: "" }, A, NOW)).toMatchObject({ error: "bad_request" });
  });

  it("a published edit waits: own approve 409, other approves, then live with history", async () => {
    const id = await live("place", "Lamka", { summary: "Old." });
    expect(await (await api("/entities/edit", { id, name: "Lamka Town", altNames: [], summary: "New." })).json()).toEqual({ ok: true, pending: true });
    expect(await (await get("/wiki/place/lamka")).text()).toContain("<h1>Lamka</h1>");
    const list = await (await api("/entities")).json<{ pending: { id: number; to: { name: string } }[] }>();
    expect(list.pending).toMatchObject([{ id, to: { name: "Lamka Town" } }]);
    const own = await api("/entities/edit/approve", { id });
    expect(own.status).toBe(409);
    expect(await own.json()).toMatchObject({ error: "own_submission" });
    expect((await api("/entities/edit/approve", { id }, "owner@example.org")).status).toBe(200);
    const html = await (await get("/wiki/place/lamka")).text();
    expect(html).toContain("<h1>Lamka Town</h1>");
    expect(html).toContain("Lamka");
    expect(JSON.parse((await env.WIKI.prepare("SELECT alt_names FROM kb_entities WHERE id = ?1").bind(id).first<{ alt_names: string }>())!.alt_names)).toEqual(["Lamka"]);
    const h = await env.WIKI.prepare("SELECT name, summary, changed_by, approved_by FROM kb_entity_history WHERE entity_id = ?1").bind(id).all();
    expect(h.results).toEqual([{ name: "Lamka", summary: "Old.", changed_by: "rev@example.org", approved_by: "owner@example.org" }]);
    expect((await api("/entities/edit/approve", { id }, "owner@example.org")).status).toBe(409);
  });

  it("the owner may approve their own change; a pending change can be discarded", async () => {
    const id = await live("clan", "Beh");
    expect(await editEntity(env, { id, name: "Beh clan", altNames: [] }, OWNER, NOW)).toEqual({ ok: true, pending: true });
    expect(await decideEdit(env, id, "approve", OWNER, NOW)).toEqual({ ok: true });
    expect(await editEntity(env, { id, name: "Beh again" }, B, NOW)).toEqual({ ok: true, pending: true });
    expect((await api("/entities/edit/discard", { id })).status).toBe(200);
    const e = await env.WIKI.prepare("SELECT name, pending_by FROM kb_entities WHERE id = ?1").bind(id).first<any>();
    expect(e).toEqual({ name: "Beh clan", pending_by: null });
    expect((await api("/entities/edit/discard", { id })).status).toBe(409);
    expect((await get("/wiki/clan/beh")).status).toBe(200);
  });
});
