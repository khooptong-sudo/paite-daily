import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { call, fakeDeps, makeAccount } from "./helpers";
import { dtop } from "../src/dtop";
import { TERMS } from "../src/consent";
import wrangler from "../wrangler.jsonc?raw";
import nav from "../public/review/nav.js?raw";
import migration from "../migrations/0075_new_words.sql?raw";

const REV = "rev@example.org", OWNER = "owner@example.org";
const rev = (email = REV) => fakeDeps({ verifyReviewer: async () => email });
const user = (name: string) => makeAccount({ name, email: `${name.replace(/\W/g, "").toLowerCase()}@example.org` });
const post = (cookie: string, path: string, body: unknown, method = "POST") => call(path, { method, headers: { Cookie: cookie }, body: JSON.stringify(body) });
const rv = (path: string, body?: unknown, email = REV) => call(`/review/api/new-words/${path}`, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }, rev(email));
type Thing = { id: number; english: string; recommended: boolean; proposals: { id: number; paite: string; name: string | null; votes: number; recommended: boolean; mine: boolean; myVote: boolean }[] };
const list = async (cookie?: string) => (await (await call("/api/new-words", cookie ? { headers: { Cookie: cookie } } : {})).json<{ things: Thing[] }>()).things;
let phone: number;

beforeEach(async () => {
  // helpers wipe the tables before each test, so the migration's seed rows are put back here.
  await env.DB.prepare(migration.slice(migration.indexOf("INSERT INTO nw_things"))).run();
  phone = (await env.DB.prepare("SELECT id FROM nw_things WHERE english = 'Phone'").first<{ id: number }>())!.id;
});
async function proposal(who: Awaited<ReturnType<typeof user>>, paite = "Aaa", showName = true, thingId = phone, open = true) {
  const r = await post(who.cookie, "/api/new-words/propose", { thingId, paite, why: "Because", showName });
  expect(r.status).toBe(200);
  const id = (await r.json<{ id: number }>()).id;
  if (open) expect((await rv("proposal/decide", { id, action: "open" })).status).toBe(200);
  return id;
}

describe("things", () => {
  it("has the seeds, open, and works signed out without names unless shown", async () => {
    const t = await list();
    expect(t).toHaveLength(20);
    const a = await user("Show Person"), b = await user("Hide Person");
    await proposal(a, "Aaa", true); await proposal(b, "Bbb", false, (await env.DB.prepare("SELECT id FROM nw_things WHERE english = 'Charger'").first<{ id: number }>())!.id);
    const text = await (await call("/api/new-words")).text();
    expect(text).toContain("Show Person"); expect(text).not.toContain("Hide Person");
    const ph = (await list()).find((x) => x.id === phone)!;
    expect(ph.proposals[0]).toMatchObject({ paite: "Aaa", votes: 0, mine: false, myVote: false });
  });
  it("suggest needs an account, limits to three a day, stays invisible until opened", async () => {
    expect((await call("/api/new-words/thing", { method: "POST", account: false, body: JSON.stringify({ english: "Drone" }) })).status).toBe(401);
    const a = await user("Suggest Person");
    expect((await post(a.cookie, "/api/new-words/thing", { english: "x" })).status).toBe(400);
    expect((await post(a.cookie, "/api/new-words/thing", { english: "phone" })).status).toBe(409);
    for (const n of ["Drone", "Printer", "Router"]) expect((await post(a.cookie, "/api/new-words/thing", { english: n })).status).toBe(200);
    expect((await post(a.cookie, "/api/new-words/thing", { english: "Tablet" })).status).toBe(429);
    expect((await list()).some((t) => t.english === "Drone")).toBe(false);
    const q = await (await rv("queue")).text();
    expect(JSON.parse(q).things).toHaveLength(3); expect(q).not.toContain("Suggest Person");
    const id = (await env.DB.prepare("SELECT id FROM nw_things WHERE english = 'Drone'").first<{ id: number }>())!.id;
    expect((await rv("thing/decide", { id, action: "reject" })).status).toBe(400);
    expect((await rv("thing/decide", { id, action: "open" })).status).toBe(200);
    expect((await list()).some((t) => t.english === "Drone")).toBe(true);
    expect((await rv("thing/decide", { id, action: "close" })).status).toBe(200);
    expect((await list()).some((t) => t.english === "Drone")).toBe(false);
    expect((await call("/review/api/new-words/queue", {}, fakeDeps({ verifyReviewer: async () => null }))).status).toBe(401);
  });
});

describe("propose", () => {
  it("needs an account, writes consent, limits, refuses duplicates and closed things", async () => {
    expect((await call("/api/new-words/propose", { method: "POST", account: false, body: JSON.stringify({ thingId: phone, paite: "Aaa" }) })).status).toBe(401);
    const a = await user("Prop Person");
    const id = await proposal(a, "Aaa", true, phone, false);
    expect(await env.DB.prepare("SELECT kind, licence, terms, method FROM consents WHERE kind = 'new_word'").first()).toEqual({ kind: "new_word", licence: "CC-BY-4.0", terms: TERMS.notice, method: "notice" });
    expect((await list()).find((t) => t.id === phone)!.proposals).toHaveLength(0);
    expect(JSON.parse(await (await rv("queue")).text()).proposals).toHaveLength(1);
    expect((await post(a.cookie, "/api/new-words/propose", { thingId: phone, paite: "Other" })).status).toBe(409);
    const b = await user("Other Person");
    await rv("proposal/decide", { id, action: "open" });
    const d = await post(b.cookie, "/api/new-words/propose", { thingId: phone, paite: "aAA" });
    expect(d.status).toBe(409);
    expect(await d.json()).toMatchObject({ error: "already_proposed", id });
    await env.DB.prepare("UPDATE nw_things SET status = 'closed' WHERE id = ?1").bind(phone).run();
    expect((await post(b.cookie, "/api/new-words/propose", { thingId: phone, paite: "Ccc" })).status).toBe(404);
  });
  it("allows five a day", async () => {
    const a = await user("Busy Person");
    const ids = (await env.DB.prepare("SELECT id FROM nw_things LIMIT 6").all<{ id: number }>()).results.map((r) => r.id);
    for (let i = 0; i < 5; i++) expect((await post(a.cookie, "/api/new-words/propose", { thingId: ids[i], paite: "Aaa" + i })).status).toBe(200);
    expect((await post(a.cookie, "/api/new-words/propose", { thingId: ids[5], paite: "Aaa5" })).status).toBe(429);
  });
  it("blocks your own proposal for a reviewer, except the owner", async () => {
    const mine = await makeAccount({ name: "Rev Writer", email: REV });
    const id = await proposal(mine, "Aaa", true, phone, false);
    expect((await rv("proposal/decide", { id, action: "open" })).status).toBe(409);
    expect(JSON.parse(await (await rv("queue")).text()).proposals).toHaveLength(0);
    const o = await makeAccount({ name: "Owner Writer", email: OWNER });
    const own = await proposal(o, "Bbb", true, phone, false);
    expect((await rv("proposal/decide", { id: own, action: "open" }, OWNER)).status).toBe(200);
  });
});

describe("vote", () => {
  it("is one per thing, can move, not for your own, not for pending or rejected", async () => {
    const a = await user("Alpha Person"), b = await user("Beta Person"), c = await user("Gamma Person");
    const pa = await proposal(a, "Aaa"), pb = await proposal(b, "Bbb"), pend = await proposal(c, "Ccc", true, phone, false);
    const vote = (who: typeof a, proposalId: number, method = "POST") => post(who.cookie, "/api/new-words/vote", { proposalId }, method);
    expect((await call("/api/new-words/vote", { method: "POST", account: false, body: JSON.stringify({ proposalId: pa }) })).status).toBe(401);
    expect((await vote(a, pa)).status).toBe(409);
    expect((await vote(a, pend)).status).toBe(404);
    expect((await vote(c, pa)).status).toBe(200);
    expect((await vote(c, pb)).status).toBe(200);
    const ph = (await list(c.cookie)).find((t) => t.id === phone)!;
    expect(ph.proposals.map((p) => [p.paite, p.votes, p.myVote])).toEqual([["Bbb", 1, true], ["Aaa", 0, false]]);
    expect((await env.DB.prepare("SELECT count(*) AS n FROM nw_votes").first<{ n: number }>())!.n).toBe(1);
    expect((await vote(c, pb, "DELETE")).status).toBe(200);
    expect((await env.DB.prepare("SELECT count(*) AS n FROM nw_votes").first<{ n: number }>())!.n).toBe(0);
    await vote(c, pa);
    await rv("proposal/decide", { id: pa, action: "reject", note: "Not a Paite word." });
    expect((await vote(b, pa)).status).toBe(404);
    expect((await env.DB.prepare("SELECT count(*) AS n FROM nw_votes").first<{ n: number }>())!.n).toBe(0);
  });
});

describe("recommend", () => {
  const glossary = async (q: string) => (await (await call("/api/dictionary?q=" + q)).text());
  it("writes a glossary row with note and name only when shown, moves, and undoes", async () => {
    const a = await user("Show Person"), b = await user("Hide Person");
    const pa = await proposal(a, "Zzaa", true), pb = await proposal(b, "Zzbb", false);
    expect((await rv("recommend", { id: pa })).status).toBe(200);
    expect(await env.DB.prepare("SELECT paite, english, note, source, contributor_name FROM glossary").all().then((r) => r.results)).toEqual([
      { paite: "Zzaa", english: "Phone", note: "New word for a modern thing, chosen by the community. Proposed by Show Person.", source: "contributed", contributor_name: "Show Person" }]);
    expect(await glossary("Zzaa")).toContain("Zzaa");
    const t = (await list()).find((x) => x.id === phone)!;
    expect(t.recommended).toBe(true); expect(t.proposals[0]).toMatchObject({ paite: "Zzaa", recommended: true });
    expect((await rv("recommend", { id: pb })).status).toBe(200);
    expect(await env.DB.prepare("SELECT paite, note, contributor_name FROM glossary").all().then((r) => r.results)).toEqual([{ paite: "Zzbb", note: "New word for a modern thing, chosen by the community.", contributor_name: null }]);
    expect((await env.DB.prepare("SELECT status FROM nw_proposals WHERE id = ?1").bind(pa).first<{ status: string }>())!.status).toBe("open");
    await env.DB.prepare("INSERT OR IGNORE INTO reviewers (email, name, added_by) VALUES ('rev2@example.org', 'Rev Two', 'o')").run();
    expect((await rv("proposal/undo", { id: pb }, "rev2@example.org")).status).toBe(404);
    expect((await rv("proposal/undo", { id: pb })).status).toBe(200);
    expect((await env.DB.prepare("SELECT count(*) AS n FROM glossary").first<{ n: number }>())!.n).toBe(0);
    expect((await env.DB.prepare("SELECT status, glossary_id FROM nw_proposals WHERE id = ?1").bind(pb).first())).toEqual({ status: "open", glossary_id: null });
  });
  it("blocks recommending your own word", async () => {
    const mine = await makeAccount({ name: "Rev Writer", email: REV });
    const id = await proposal(mine, "Zzaa", true, phone, false);
    await env.DB.prepare("UPDATE nw_proposals SET status = 'open' WHERE id = ?1").bind(id).run();
    expect((await rv("recommend", { id })).status).toBe(409);
  });
  it("shows Added by on the dictionary page", async () => {
    const a = await user("Show Person"), id = await proposal(a, "Zzaa", true);
    await rv("recommend", { id });
    const html = await (await call("/dictionary/zzaa")).text();
    expect(html).toContain("Added by Show Person"); expect(html).toContain("chosen by the community");
  });
});

describe("withdraw and mine", () => {
  it("withdraws only your own pending or open word and lists yours with notes", async () => {
    const a = await user("Mine Person"), b = await user("Else Person");
    const id = await proposal(a, "Aaa", true, phone, false);
    expect((await post(b.cookie, `/api/new-words/${id}/withdraw`, {})).status).toBe(404);
    const j = await (await call("/api/new-words/mine", { headers: { Cookie: a.cookie } })).json<{ proposals: { status: string }[] }>();
    expect(j.proposals).toMatchObject([{ status: "pending" }]);
    expect((await post(a.cookie, `/api/new-words/${id}/withdraw`, {})).status).toBe(200);
    expect((await (await call("/api/new-words/mine", { headers: { Cookie: a.cookie } })).json<{ proposals: unknown[] }>()).proposals).toHaveLength(0);
  });
});

describe("page and links", () => {
  it("renders worker-first with dtop, preloads and the notice; menus, nav and dictionary carry it", async () => {
    const r = await call("/new-words");
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain(dtop("newwords"));
    expect(html).toContain("<h1>Paite words for new things</h1>");
    expect(html).toContain('src="/new-words.js"');
    expect(html).toContain(TERMS.notice);
    for (const f of ["youngserif-latin", "instrumentserif-italic-latin", "inter-latin"]) expect(html).toContain(`<link rel="preload" href="/fonts/${f}.woff2" as="font" type="font/woff2" crossorigin>`);
    expect(wrangler).toContain('"/try","/new-words","/read"');
    const h = dtop("");
    expect(/<div class="dtop-pop">[^]*?<\/div>/.exec(h)![0]).toContain('href="/new-words"');
    expect(/<nav class="dtop-sheet"[^]*?<\/nav>/.exec(h)![0]).toContain('<a href="/new-words"><b>New words<span class="dtop-new">New</span>');
    expect(nav).toContain('["/review/new-words", "New words"]');
    expect(await (await call("/learn")).text()).toContain('href="/new-words"');
    expect(await (await call("/dictionary")).text()).toContain('href="/new-words"');
    expect(await (await call("/sitemap-pages.xml")).text()).toContain("/new-words");
  });
  it("my reviews lists decisions with undo", async () => {
    const a = await user("Mine Person"); await proposal(a, "Aaa");
    const j = await (await call("/review/api/mine", {}, rev())).json<{ items: { kind: string; undo: { path: string } | null }[] }>();
    expect(j.items.find((i) => i.kind === "nwproposal")!.undo!.path).toBe("/review/api/new-words/proposal/undo");
  });
});
