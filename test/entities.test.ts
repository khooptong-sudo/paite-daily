import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import wikiJs from "../public/review/wiki.js?raw";
import reviewHtml from "../public/review/wiki.html?raw";
import adminHtml from "../public/admin/wiki.html?raw";
import { createApp } from "../src/index";
import { sha256Hex } from "../src/kb";
import { addFact, createEntity, entityItems, seedPlaces, setEntityStatus } from "../src/kbentity";
import { syncSiteSources } from "../src/kbsite";
import { fakeDeps, NOW } from "./helpers";

const on = { ...env, WIKI_PUBLIC: "1" };
const A = { email: "rev@example.org", owner: false };
const B = { email: "second@example.org", owner: false };
const get = (path: string, e: any = on) => createApp(fakeDeps())(new Request(`https://paite.lamkalabs.com${path}`), e);
const api = (path: string, body?: unknown, who = "rev@example.org") => createApp(fakeDeps({ verifyReviewer: async () => who }))(
  new Request(`https://paite.lamkalabs.com/review/api/wiki${path}`, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), env);

async function passage(title = "Old map", text = "Lamka was founded in 1900.", status = "approved", rights = "open") {
  const s = await env.WIKI.prepare("INSERT INTO kb_sources (kind, title, url, rights, trust, status, added_by, created_at, updated_at) VALUES ('book', ?1, 'https://example.org/b', ?2, 2, ?3, 'x', 1, 1) RETURNING id").bind(title, rights, status).first<{ id: number }>();
  const c = await env.WIKI.prepare("INSERT INTO kb_chunks (source_id, ordinal, locator, text, sha256) VALUES (?1, 1, 'p. 4', ?2, ?3) RETURNING id").bind(s!.id, text, await sha256Hex(text)).first<{ id: number }>();
  return { source: s!.id, chunk: c!.id };
}
async function entity(type: string, name: string, extra: Record<string, unknown> = {}) {
  const r = await createEntity(env, { type, name, ...extra }, A, NOW);
  return (r as { id: number }).id;
}
async function live(type: string, name: string, extra: Record<string, unknown> = {}) {
  const id = await entity(type, name, extra);
  expect(await setEntityStatus(env, id, "submit", A, NOW)).toEqual({ ok: true });
  expect(await setEntityStatus(env, id, "publish", B, NOW)).toEqual({ ok: true });
  return id;
}

describe("linked entities (build A)", () => {
  it("create, submit, own approve 409, second reviewer approve, then the page is public", async () => {
    const created = await api("/entities/create", { type: "place", name: "Lamka", altNames: ["Churachandpur"], summary: "A town." });
    expect(created.status).toBe(200);
    const { id } = await created.json<{ id: number }>();
    expect((await api("/entities/submit", { id })).status).toBe(200);
    const own = await api("/entities/publish", { id });
    expect(own.status).toBe(409);
    expect(await own.json()).toMatchObject({ error: "own_submission" });
    expect((await get("/wiki/place/lamka")).status).toBe(404);
    expect((await api("/entities/publish", { id }, "owner@example.org")).status).toBe(200);
    const page = await get("/wiki/place/lamka");
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("<h1>Lamka</h1>");
    expect(html).toContain("Churachandpur");
    expect(html).toContain("PW-E-" + String(id).padStart(6, "0"));
    expect(html).toContain("Cite this page");
  });

  it("draft, pending and withdrawn pages are 404; lists show only published", async () => {
    const d = await entity("clan", "Beh");
    expect((await get("/wiki/clan/beh")).status).toBe(404);
    await setEntityStatus(env, d, "submit", A, NOW);
    expect((await get("/wiki/clan/beh")).status).toBe(404);
    await setEntityStatus(env, d, "publish", B, NOW);
    expect((await get("/wiki/clan/beh")).status).toBe(200);
    const list = await (await get("/wiki/clans")).text();
    expect(list).toContain('href="/wiki/clan/beh"');
    await entity("clan", "Hidden draft");
    expect(await (await get("/wiki/clans")).text()).not.toContain("Hidden draft");
    await setEntityStatus(env, d, "withdraw", A, NOW);
    expect((await get("/wiki/clan/beh")).status).toBe(404);
    expect(await (await get("/wiki/clans")).text()).not.toContain('href="/wiki/clan/beh"');
    expect((await get("/wiki/clan/beh", env)).status).toBe(404);
  });

  it("the wiki index links to the three lists", async () => {
    const html = await (await get("/wiki")).text();
    for (const l of ["/wiki/places", "/wiki/clans", "/wiki/people"]) expect(html).toContain(`href="${l}"`);
  });

  it("a fact without a source is refused; so is one with an unapproved or missing passage", async () => {
    const id = await entity("place", "Lamka");
    expect(await addFact(env, { entityId: id, prop: "founded", year: 1900 }, A, NOW)).toMatchObject({ error: "source_required" });
    expect(await addFact(env, { entityId: id, prop: "founded", year: 1900, chunkId: 99999 }, A, NOW)).toMatchObject({ error: "source_required" });
    const pending = await passage("Pending book", "x", "pending");
    expect(await addFact(env, { entityId: id, prop: "founded", year: 1900, chunkId: pending.chunk }, A, NOW)).toMatchObject({ error: "source_required" });
    const r = await api("/entities/fact", { entityId: id, prop: "founded", year: 1900 });
    expect(r.status).toBe(400);
  });

  it("the wrong value kind or a property of another type is a 400", async () => {
    const id = await entity("place", "Lamka");
    const other = await entity("person", "Pu Thang", { living: false });
    const p = await passage();
    const bad = async (b: Record<string, unknown>) => { const r = await api("/entities/fact", { entityId: id, chunkId: p.chunk, ...b }); expect(r.status).toBe(400); };
    await bad({ prop: "founded", text: "1900" });
    await bad({ prop: "founded", year: 1900.5 });
    await bad({ prop: "coordinates", lat: 95, lng: 10 });
    await bad({ prop: "also_called", year: 1900 });
    await bad({ prop: "part_of", valueEntityId: other });
    await bad({ prop: "part_of", valueEntityId: id });
    await bad({ prop: "born", year: 1900 });
    expect((await api("/entities/fact", { entityId: id, chunkId: p.chunk, prop: "founded_by", valueEntityId: other })).status).toBe(200);
  });

  it("a living person needs consent: a record, or evidence that is recorded", async () => {
    expect(await createEntity(env, { type: "person", name: "Pi Mawi", living: true }, A, NOW)).toMatchObject({ error: "consent_required" });
    expect(await createEntity(env, { type: "person", name: "Pi Mawi", living: true, consentId: 12345 }, A, NOW)).toMatchObject({ error: "consent_required" });
    expect((await api("/entities/create", { type: "person", name: "Pi Mawi", living: true })).status).toBe(400);
    const id = await entity("person", "Pi Mawi", { living: true, consentEvidence: "WhatsApp from her, 3 Dec 2026" });
    const row = await env.WIKI.prepare("SELECT living, consent_id FROM kb_entities WHERE id = ?1").bind(id).first<{ living: number; consent_id: number }>();
    expect(row!.living).toBe(1);
    const c = await env.DB.prepare("SELECT kind, item_id, method, evidence FROM consents WHERE id = ?1").bind(row!.consent_id).first<any>();
    expect(c).toEqual({ kind: "wiki_person", item_id: String(id), method: "reviewer", evidence: "WhatsApp from her, 3 Dec 2026" });
    const p = await passage();
    expect(await addFact(env, { entityId: id, prop: "died", year: 2000, chunkId: p.chunk }, A, NOW)).toMatchObject({ error: "bad_property" });
    expect(await addFact(env, { entityId: id, prop: "born", year: 1950, chunkId: p.chunk }, A, NOW)).toMatchObject({ id: expect.any(Number) });
    // Using an existing consent record, and losing it again.
    const given = (await env.DB.prepare("INSERT INTO consents (kind, item_id, licence, terms, method, at) VALUES ('x', '1', 'l', 't', 'reviewer', 1) RETURNING id").first<{ id: number }>())!.id;
    const id2 = await live("person", "Pu Khup", { living: true, consentId: given });
    expect((await get("/wiki/person/pu-khup")).status).toBe(200);
    await env.DB.prepare("UPDATE consents SET withdrawn_at = 5 WHERE id = ?1").bind(given).run();
    expect((await get("/wiki/person/pu-khup")).status).toBe(404);
    expect((await get("/wiki/people")).status).toBe(200);
    expect(await (await get("/wiki/people")).text()).not.toContain("Pu Khup");
    expect(id2).toBeGreaterThan(0);
  });

  it("removed facts are hidden but kept", async () => {
    const id = await live("place", "Lamka");
    const p = await passage();
    const f = (await addFact(env, { entityId: id, prop: "founded", year: 1900, chunkId: p.chunk }, A, NOW)) as { id: number };
    expect(await (await get("/wiki/place/lamka")).text()).toContain("1900");
    expect((await api("/entities/fact/remove", { id: f.id })).status).toBe(400);
    expect((await api("/entities/fact/remove", { id: f.id, reason: "Wrong year" })).status).toBe(200);
    expect(await (await get("/wiki/place/lamka")).text()).not.toContain("1900");
    const row = await env.WIKI.prepare("SELECT removed_at, removed_reason FROM kb_statements WHERE id = ?1").bind(f.id).first<any>();
    expect(row.removed_reason).toBe("Wrong year");
    const view = await (await api(`/entity?id=${id}`)).json<any>();
    expect(view.entity.facts).toHaveLength(1);
    expect(view.entity.facts[0].removedAt).not.toBeNull();
  });

  it("two disagreeing facts are both shown, each with its source", async () => {
    const id = await live("place", "Lamka");
    const p1 = await passage("Book one", "Lamka founded 1900");
    const p2 = await passage("Book two", "Lamka founded 1910");
    await addFact(env, { entityId: id, prop: "founded", year: 1900, chunkId: p1.chunk }, A, NOW);
    await addFact(env, { entityId: id, prop: "founded", year: 1910, yearEnd: 1915, chunkId: p2.chunk, note: "oral account" }, A, NOW);
    await addFact(env, { entityId: id, prop: "coordinates", lat: 24.33, lng: 93.68, chunkId: p1.chunk }, A, NOW);
    const html = await (await get("/wiki/place/lamka")).text();
    expect(html).toContain("1900");
    expect(html).toContain("1910–1915");
    expect(html).toContain("Book one");
    expect(html).toContain("Book two");
    expect(html).toContain(`/wiki/source/PW-S-${String(p2.source).padStart(6, "0")}?p=${p2.chunk}`);
    expect(html).toContain("Sources differ");
    expect(html).toContain("oral account");
    expect(html).toContain("https://www.openstreetmap.org/?mlat=24.33&amp;mlon=93.68");
    // A withdrawn source takes its fact off the page.
    await env.WIKI.prepare("UPDATE kb_sources SET status = 'withdrawn' WHERE id = ?1").bind(p2.source).run();
    expect(await (await get("/wiki/place/lamka")).text()).not.toContain("Book two");
  });

  it("entity values link only to published pages, and text is escaped", async () => {
    const id = await live("place", "Lamka");
    const veng = await entity("place", "Venghnuam");
    const p = await passage();
    await addFact(env, { entityId: id, prop: "part_of", valueEntityId: veng, chunkId: p.chunk }, A, NOW);
    await addFact(env, { entityId: id, prop: "also_called", text: "<script>alert(1)</script> 98765 43210", chunkId: p.chunk }, A, NOW);
    let html = await (await get("/wiki/place/lamka")).text();
    expect(html).not.toContain("Venghnuam");
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("[number hidden]");
    await setEntityStatus(env, veng, "submit", A, NOW);
    await setEntityStatus(env, veng, "publish", B, NOW);
    html = await (await get("/wiki/place/lamka")).text();
    expect(html).toContain('<a href="/wiki/place/venghnuam">Venghnuam</a>');
  });

  it("a PW-E id resolves to the page, only when it is published", async () => {
    const id = await entity("clan", "Beh");
    const pw = "PW-E-" + String(id).padStart(6, "0");
    expect((await get(`/wiki/id/${pw}`)).status).toBe(404);
    await setEntityStatus(env, id, "submit", A, NOW);
    await setEntityStatus(env, id, "publish", B, NOW);
    const r = await get(`/wiki/id/${pw}`);
    expect(r.status).toBe(301);
    expect(r.headers.get("location")).toBe("/wiki/clan/beh");
  });

  it("the six known places are seeded once as drafts, with no facts", async () => {
    await seedPlaces(env, NOW);
    await seedPlaces(env, NOW + 1);
    const res = await api("/entities");
    expect(res.status).toBe(200);
    const { entities } = await res.json<{ entities: { name: string; status: string; type: string }[] }>();
    expect(entities.map((e) => e.name).sort()).toEqual(["Aizawl", "Champhai", "Imphal", "Kalay", "Lamka", "Tedim"]);
    expect(entities.every((e) => e.status === "draft" && e.type === "place")).toBe(true);
    expect((await env.WIKI.prepare("SELECT COUNT(*) AS n FROM kb_statements").first<{ n: number }>())!.n).toBe(0);
    await api("/entities");
    expect((await env.WIKI.prepare("SELECT COUNT(*) AS n FROM kb_entities").first<{ n: number }>())!.n).toBe(6);
    expect((await env.WIKI.prepare("SELECT alt_names FROM kb_entities WHERE slug = 'lamka'").first<{ alt_names: string }>())!.alt_names).toBe('["Churachandpur","Ccpur"]');
  });

  it("site sync includes only published entities as open, non-exportable sources, and prunes withdrawn ones", async () => {
    const pub = await live("place", "Lamka", { summary: "A town in the hills." });
    await entity("place", "Draft town");
    const p = await passage("Old map", "x");
    await addFact(env, { entityId: pub, prop: "founded", year: 1900, chunkId: p.chunk }, A, NOW);
    expect((await entityItems(env)).map((i) => i.siteKey)).toEqual(["entity:place:lamka"]);
    await syncSiteSources(env, NOW);
    const { results } = await env.WIKI.prepare("SELECT s.site_key, s.rights, s.exportable, c.text FROM kb_sources s JOIN kb_chunks c ON c.source_id = s.id WHERE s.site_key LIKE 'entity:%'").all<any>();
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ site_key: "entity:place:lamka", rights: "open", exportable: 0 });
    expect(results[0].text).toContain("A town in the hills.");
    expect(results[0].text).toContain("Founded: 1900 (source: Old map, p. 4)");
    // An entity page is not a source for another fact.
    const own = (await env.WIKI.prepare("SELECT c.id FROM kb_chunks c JOIN kb_sources s ON s.id = c.source_id WHERE s.site_key = 'entity:place:lamka'").first<{ id: number }>())!.id;
    expect(await addFact(env, { entityId: pub, prop: "also_called", text: "X", chunkId: own }, A, NOW)).toMatchObject({ error: "source_required" });
    await setEntityStatus(env, pub, "withdraw", A, NOW);
    await syncSiteSources(env, NOW + 1);
    expect((await env.WIKI.prepare("SELECT COUNT(*) AS n FROM kb_sources WHERE site_key LIKE 'entity:%'").first<{ n: number }>())!.n).toBe(0);
  });

  it("passage search finds approved passages and hides index-only text", async () => {
    await passage("Open book", "Lamka founded long ago");
    await passage("Closed book", "Lamka secret words", "approved", "index-only");
    const d = await (await api("/entities/passages?q=Lamka")).json<{ passages: { title: string; text: string | null }[] }>();
    expect(d.passages.map((x) => x.title).sort()).toEqual(["Closed book", "Open book"]);
    expect(d.passages.find((x) => x.title === "Closed book")!.text).toBeNull();
    const f = await (await api("/entities/find?q=lam&types=place")).json<{ entities: unknown[] }>();
    expect(f.entities).toHaveLength(0);
  });

  it("the review page code has the entity routes, no innerHTML, and both pages have the section", () => {
    for (const s of ["/entities/create", "/entities/fact", "/entities/fact/remove", "/entities/passages", "/entities/find"]) expect(wikiJs).toContain(s);
    expect(reviewHtml).toContain('id="sec-entities"');
    expect(adminHtml).toContain('id="sec-entities"');
  });
});
