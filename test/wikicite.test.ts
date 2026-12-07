import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/index";
import { sha256Hex } from "../src/kb";
import { draftArticle, saveArticle, setStatus, signArticle } from "../src/kbarticle";
import { parsePwId, pwId } from "../src/pwid";
import { hideContacts } from "../src/privacy";
import { syncSiteSources } from "../src/kbsite";
import { fakeDeps, NOW } from "./helpers";

const keyed = { ...env, DEEPSEEK_API_KEY: "k" };
const reply = (o: unknown) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(o) } }] }));
const model = (o: unknown) => (async () => reply(o)) as unknown as typeof fetch;
const on = { ...env, WIKI_PUBLIC: "1" };
const page = (path: string, e: any = on) => createApp(fakeDeps())(new Request(`https://paite.lamkalabs.com${path}`), e);
const REV = { email: "rev@example.org", owner: false };
const WHO = { email: "creator@example.org" };
const SAY = "Testword alpha";

async function seed() {
  await env.DB.prepare("INSERT INTO proverbs (kind, paite, english, explainer, explainer_en, entered_from, status) VALUES ('idiom', ?1, 'Two heads', NULL, 'Sharing brings strength', 'pai2en', 'live')").bind(SAY).run();
  await syncSiteSources(env, NOW);
  const c = (await env.WIKI.prepare("SELECT c.id AS chunk, c.source_id AS src FROM kb_chunks c WHERE c.text LIKE ?1").bind(`%${SAY}%`).first<{ chunk: number; src: number }>())!;
  return c;
}
const sign = async (id: number) => {
  const revId = (await env.WIKI.prepare("SELECT rev_id FROM kb_articles WHERE id = ?1").bind(id).first<{ rev_id: number }>())!.rev_id;
  await signArticle(env, { id, revId }, REV, NOW);
};
const blocksFor = (chunk: number) => [{ type: "heading", text: "Overview" }, { type: "text", text: "Sharing brings strength.", cites: [chunk] }, { type: "quote", chunk, text: SAY }];
async function published() {
  const { chunk, src } = await seed();
  const id = ((await draftArticle(keyed, model({ blocks: blocksFor(chunk) }), { title: "What brings strength", topic: "strength" }, WHO, NOW)) as { id: number }).id;
  await setStatus(env, id, "submit", { ...WHO, owner: false }, NOW);
  await sign(id);
  await setStatus(env, id, "publish", REV, NOW);
  const rev = async () => (await env.WIKI.prepare("SELECT rev_id FROM kb_articles WHERE id = ?1").bind(id).first<{ rev_id: number }>())!.rev_id;
  return { id, chunk, src, rev };
}
async function addBook(rights: string, status: string, text: string) {
  const s = await env.WIKI.prepare("INSERT INTO kb_sources (kind, title, author, url, rights, rights_note, trust, status, added_by, decided_by, created_at, updated_at) VALUES ('book', 'Old Book', 'A. Writer', 'https://example.org/b', ?1, 'secret note', 2, ?2, 'adder@example.org', 'decider@example.org', 1, 1) RETURNING id").bind(rights, status).first<{ id: number }>();
  const c = await env.WIKI.prepare("INSERT INTO kb_chunks (source_id, ordinal, locator, text, sha256) VALUES (?1, 1, 'p. 1', ?2, ?3) RETURNING id").bind(s!.id, text, await sha256Hex(text)).first<{ id: number }>();
  return { src: s!.id, chunk: c!.id };
}

describe("wiki citations and ids", () => {
  it("pwId / parsePwId", () => {
    expect(pwId("A", 123)).toBe("PW-A-000123");
    expect(pwId("P", 1234567)).toBe("PW-P-1234567");
    expect(parsePwId("PW-S-000042")).toEqual({ kind: "S", n: 42 });
    for (const bad of ["PW-X-000001", "pw-a-000001", "PW-A-12", "PW-A-000000", "PW-A-000001x"]) expect(parsePwId(bad)).toBeNull();
  });

  it("hideContacts", () => {
    expect(hideContacts("call +91 98765 43210 now")).toBe("call [number hidden] now");
    expect(hideContacts("9876543210")).toBe("[number hidden]");
    for (const keep of ["1952", "page 12", "12-14"]) expect(hideContacts(keep)).toBe(keep);
  });

  it("publishing stamps the revision", async () => {
    const { rev } = await published();
    const r = await env.WIKI.prepare("SELECT published_at AS at FROM kb_article_revs WHERE id = ?1").bind(await rev()).first<{ at: number }>();
    expect(r!.at).toBe(NOW);
  });

  it("article page has the cite box and passage links", async () => {
    const { id, chunk, src, rev } = await published();
    const html = await (await page("/wiki/what-brings-strength")).text();
    const v = `https://paite.lamkalabs.com/wiki/v/${await rev()}`;
    expect(html).toContain(pwId("A", id));
    expect(html).toContain("Cite this page");
    expect(html).toContain(`Retrieved `);
    expect(html).toContain(`, from ${v}`);
    expect(html).toContain(`Accessed `);
    expect(html).toContain(`url = {${v}}`);
    expect(html).toContain(`/wiki/source/${pwId("S", src)}#p-${chunk}`);
    expect(html).toContain("(current)");
    expect(html).not.toContain("creator@example.org");
  });

  it("old versions render with a banner; drafts, current and withdrawn behave", async () => {
    const { id, chunk, rev } = await published();
    const first = await rev();
    expect((await page(`/wiki/v/${first}`)).status).toBe(301);
    expect((await page(`/wiki/v/${first}`)).headers.get("location")).toBe("/wiki/what-brings-strength");
    await setStatus(env, id, "return", REV, NOW);
    expect(await saveArticle(env, { id, blocks: [...blocksFor(chunk), { type: "text", text: "More.", cites: [chunk] }], note: null }, WHO, NOW)).toEqual({ ok: true });
    const draftRev = await rev();
    await setStatus(env, id, "submit", { ...WHO, owner: false }, NOW);
    expect((await page(`/wiki/v/${draftRev}`)).status).toBe(404);
    await sign(id);
    await setStatus(env, id, "publish", REV, NOW + 86_400_000);
    const old = await page(`/wiki/v/${first}`);
    expect(old.status).toBe(200);
    const html = await old.text();
    expect(html).toContain("This is an older version of this page");
    expect(html).toContain('name="robots" content="noindex"');
    expect(html).toContain('href="https://paite.lamkalabs.com/wiki/what-brings-strength"');
    expect((await page(`/wiki/v/${await rev()}`)).status).toBe(301);
    await setStatus(env, id, "withdraw", REV, NOW);
    expect((await page(`/wiki/v/${first}`)).status).toBe(404);
  });

  it("resolver redirects", async () => {
    const { id, chunk, src } = await published();
    const to = async (p: string) => { const r = await page(p); return [r.status, r.headers.get("location")]; };
    expect(await to(`/wiki/id/${pwId("A", id)}`)).toEqual([301, "/wiki/what-brings-strength"]);
    expect(await to(`/wiki/id/${pwId("S", src)}`)).toEqual([301, `/wiki/source/${pwId("S", src)}`]);
    expect(await to(`/wiki/id/${pwId("P", chunk)}`)).toEqual([301, `/wiki/source/${pwId("S", src)}?p=${chunk}#p-${chunk}`]);
    expect((await page("/wiki/id/PW-A-009999")).status).toBe(404);
    expect((await page("/wiki/id/nonsense")).status).toBe(404);
    expect((await page("/wiki/id/PW-P-009999")).status).toBe(404);
  });

  it("source page", async () => {
    const open = await addBook("open", "approved", "Call 9876543210 for a copy");
    const html = await (await page(`/wiki/source/${pwId("S", open.src)}?p=${open.chunk}`)).text();
    expect(html).toContain("Old Book");
    expect(html).toContain("Open to share");
    expect(html).toContain(`id="p-${open.chunk}"`);
    expect(html).toContain("[number hidden]");
    expect(html).not.toContain("9876543210");
    expect(html).toContain("This source has 1 passage in the Paite Wiki.");
    for (const secret of ["@example.org", "secret note", "adder", "decider"]) expect(html).not.toContain(secret);
    const q = await addBook("quote-only", "approved", "Hidden words here");
    const qh = await (await page(`/wiki/source/${pwId("S", q.src)}?p=${q.chunk}`)).text();
    expect(qh).toContain(pwId("P", q.chunk));
    expect(qh).not.toContain("Hidden words here");
    const pend = await addBook("open", "pending", "x");
    expect((await page(`/wiki/source/${pwId("S", pend.src)}`)).status).toBe(404);
    expect((await page(`/wiki/source/PW-S-0${String(open.src).padStart(6, "0")}`)).status).toBe(404);
  });
});
