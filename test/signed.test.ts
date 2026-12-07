import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/index";
import { sha256Hex } from "../src/kb";
import { draftArticle, getArticle, saveArticle, setStatus, signArticle, SIGN_STATEMENT, unsignArticle } from "../src/kbarticle";
import { syncSiteSources } from "../src/kbsite";
import { fakeDeps, NOW } from "./helpers";

const keyed = { ...env, DEEPSEEK_API_KEY: "k" };
const on = { ...env, WIKI_PUBLIC: "1" };
const reply = (o: unknown) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(o) } }] }));
const model = (o: unknown) => (async () => reply(o)) as unknown as typeof fetch;
const page = (path: string) => createApp(fakeDeps())(new Request(`https://paite.lamkalabs.com${path}`), on);
const WHO = { email: "creator@example.org" };
const ED = { email: "editor@example.org", owner: false };
const REV = { email: "rev@example.org", owner: false }; // "Rev One" from the REVIEWERS secret
const SAY = "Testword alpha";
const TITLE = "What brings strength";

async function setup() {
  await env.DB.prepare("INSERT INTO proverbs (kind, paite, english, explainer, explainer_en, entered_from, status) VALUES ('idiom', ?1, 'Two heads', NULL, 'Sharing brings strength', 'pai2en', 'live')").bind(SAY).run();
  await env.DB.prepare("INSERT INTO reviewers (email, name, added_by) VALUES ('editor@example.org', 'Ed Itor', 'owner@example.org')").run();
  await syncSiteSources(env, NOW);
  const chunk = (await env.WIKI.prepare("SELECT id FROM kb_chunks WHERE text LIKE ?1").bind(`%${SAY}%`).first<{ id: number }>())!.id;
  const blocks = [{ type: "heading", text: "Overview" }, { type: "text", text: "Sharing brings strength.", cites: [chunk] }, { type: "quote", chunk, text: SAY }];
  const id = ((await draftArticle(keyed, model({ blocks }), { title: TITLE, topic: "strength" }, WHO, NOW)) as { id: number }).id;
  return { id, chunk, blocks };
}
const rev = async (id: number) => (await env.WIKI.prepare("SELECT rev_id FROM kb_articles WHERE id = ?1").bind(id).first<{ rev_id: number }>())!.rev_id;
const sign = async (id: number, who = REV) => signArticle(env, { id, revId: await rev(id) }, who, NOW);
const edit = (id: number, chunk: number, text: string, who = ED) => saveArticle(env, { id, blocks: [{ type: "text", text, cites: [chunk] }], note: null }, who, NOW);

describe("signed articles", () => {
  it("signs the current version only, by humans, in draft or pending; role follows who saved", async () => {
    const { id, chunk } = await setup();
    const old = await rev(id);
    await edit(id, chunk, "Reworded.");
    expect(await signArticle(env, { id, revId: old }, REV, NOW)).toEqual({ error: "stale" });
    expect(await signArticle(env, { id, revId: await rev(id) }, { email: "ai:deepseek-chat" }, NOW)).toEqual({ error: "forbidden" });
    expect(await sign(id, REV)).toEqual({ ok: true });
    expect(await sign(id, ED)).toEqual({ ok: true });
    expect(await sign(id, REV)).toEqual({ ok: true }); // again: no second row
    const a = await getArticle(env, id);
    expect(a!.signs.map((s) => [s.name, s.role])).toEqual([["Rev One", "checker"], ["Ed Itor", "author"]]);
    await setStatus(env, id, "submit", { ...WHO, owner: false }, NOW);
    expect(await sign(id, { email: "owner@example.org", owner: true })).toEqual({ ok: true });
    await env.WIKI.prepare("UPDATE kb_articles SET status = 'published' WHERE id = ?1").bind(id).run();
    expect(await sign(id, { email: "x@example.org", owner: false })).toEqual({ error: "wrong_status" });
    expect(await signArticle(env, { id: 999, revId: 1 }, REV, NOW)).toEqual({ error: "not_found" });
  });

  it("publish needs a signature on the current version; a later save needs a new one", async () => {
    const { id, chunk } = await setup();
    await edit(id, chunk, "First text.");
    await setStatus(env, id, "submit", { ...WHO, owner: false }, NOW);
    expect(await setStatus(env, id, "publish", REV, NOW)).toMatchObject({ error: "unsigned" });
    await sign(id, REV);
    await edit(id, chunk, "Second text.");
    expect(await setStatus(env, id, "publish", REV, NOW)).toMatchObject({ error: "unsigned" });
    await sign(id, REV);
    expect(await setStatus(env, id, "publish", REV, NOW)).toEqual({ ok: true });
  });

  it("only the signer unsigns, and not after publishing", async () => {
    const { id, chunk } = await setup();
    await edit(id, chunk, "Text.");
    await sign(id, REV);
    const revId = await rev(id);
    expect(await unsignArticle(env, { id, revId }, ED, NOW)).toEqual({ error: "not_found" });
    expect(await unsignArticle(env, { id, revId }, REV, NOW)).toEqual({ ok: true });
    expect((await getArticle(env, id))!.signs).toHaveLength(0);
    expect(await sign(id, REV)).toEqual({ ok: true }); // can sign again after removing
    await setStatus(env, id, "submit", { ...WHO, owner: false }, NOW);
    expect(await setStatus(env, id, "publish", REV, NOW)).toEqual({ ok: true });
    expect(await unsignArticle(env, { id, revId }, REV, NOW)).toEqual({ error: "wrong_status" });
  });

  it("the public page, an old version and the cite strings carry the signers' names", async () => {
    const { id, chunk } = await setup();
    await env.DB.prepare("INSERT INTO writers (email, name, slug, created_at) VALUES ('editor@example.org', 'Ed Itor', 'ed-itor', 1)").run();
    await edit(id, chunk, "Version one.");
    await sign(id, ED);
    await sign(id, REV);
    await setStatus(env, id, "submit", { ...WHO, owner: false }, NOW);
    await setStatus(env, id, "publish", REV, NOW);
    const first = await rev(id);
    let html = await (await page("/wiki/what-brings-strength")).text();
    expect(html).toContain('<p class="byline">By <a href="/writings/by/ed-itor">Ed Itor</a></p>');
    expect(html).toContain('<p class="byline">Checked by Rev One</p>');
    expect(html).toContain("Ed Itor. (2027, ");
    expect(html).toContain("author = {Ed Itor}");
    expect(html).not.toContain("@example.org");
    expect(html).not.toContain(SIGN_STATEMENT);
    // A second version, signed only by the owner as a checker.
    await setStatus(env, id, "return", REV, NOW);
    await edit(id, chunk, "Version two.");
    await sign(id, { email: "owner@example.org", owner: true });
    await setStatus(env, id, "submit", { ...WHO, owner: false }, NOW);
    await setStatus(env, id, "publish", REV, NOW + 86_400_000);
    html = await (await page(`/wiki/v/${first}`)).text();
    expect(html).toContain('<p class="byline">By <a href="/writings/by/ed-itor">Ed Itor</a></p>');
    expect(html).toContain("Checked by Rev One");
    expect(html).toContain("signed by Min Khooptong");
    expect(html).toContain("signed by <a href=\"/writings/by/ed-itor\">Ed Itor</a>, Rev One");
    html = await (await page("/wiki/what-brings-strength")).text();
    expect(html).toContain('<p class="byline">Checked by Min Khooptong</p>');
    expect(html).not.toContain("By <a");
    expect(html).toContain("Paite Wiki contributors."); // nobody signed as author of version two
  });

  it("signing writes a consent row and unsigning withdraws it", async () => {
    const { id, chunk } = await setup();
    await edit(id, chunk, "Text.");
    await sign(id, ED);
    const row = () => env.DB.prepare("SELECT kind, item_id, who, who_name, licence, terms, method, withdrawn_at FROM consents WHERE kind = 'article_sign'").first<any>();
    expect(await row()).toMatchObject({ who: ED.email, who_name: "Ed Itor", licence: "CC-BY-4.0", terms: SIGN_STATEMENT, method: "checkbox", withdrawn_at: null });
    await unsignArticle(env, { id, revId: await rev(id) }, ED, NOW + 5);
    expect((await row()).withdrawn_at).toBe(NOW + 5);
  });

  it("the routes sign, show names without emails, and refuse an unsigned publish", async () => {
    const { id, chunk } = await setup();
    await edit(id, chunk, "Text.");
    const call = (path: string, body: unknown, method = "POST", who = "rev@example.org") => createApp(fakeDeps({ verifyReviewer: async () => who }))(
      new Request(`https://paite.lamkalabs.com/review/api/wiki${path}`, { method, headers: { "content-type": "application/json" }, body: method === "POST" ? JSON.stringify(body) : undefined }), env);
    await call("/articles/submit", { id }, "POST", "editor@example.org");
    const pub = await call("/articles/publish", { id });
    expect(pub.status).toBe(409);
    expect(await pub.json()).toMatchObject({ error: "unsigned" });
    expect((await call("/articles/sign", { id, revId: 1e9 })).status).toBe(409);
    expect((await call("/articles/sign", { id, revId: await rev(id) })).status).toBe(200);
    const got = await (await call(`/article?id=${id}`, null, "GET")).text();
    expect(got).not.toContain("rev@example.org");
    expect(JSON.parse(got).article.signs[0]).toMatchObject({ name: "Rev One", role: "checker", mine: true });
    expect(JSON.parse(got).article.signStatement).toBe(SIGN_STATEMENT);
    expect((await call("/articles/publish", { id })).status).toBe(200);
  });
});
