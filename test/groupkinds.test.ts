import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import wrangler from "../wrangler.jsonc?raw";
import { dtop } from "../src/dtop";
import { call, makeAccount, NOW } from "./helpers";

const post = (path: string, who: { cookie: string }, body: unknown = {}) => call(path, { method: "POST", body: JSON.stringify(body), headers: { Cookie: who.cookie }, account: false });
const make = async (who: { cookie: string }, name: string) => ((await (await post("/api/groups", who, { name })).json()) as any).id as number;
const pub = (id: number, who: { cookie: string }, kind?: string, line = "") => post(`/api/groups/${id}/wall`, who, { public: true, line, kind });
const counts = (id: number, s: number, r: number, w: number, sm = 0, rm = 0, wm = 0) => env.DB.prepare("INSERT OR REPLACE INTO group_counts (group_id, sentences_month, sentences_all, recordings_month, recordings_all, words_month, words_all, month, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)")
  .bind(id, sm, s, rm, r, wm, w, new Date(NOW).toISOString().slice(0, 7), NOW).run();
const text = async (path: string) => (await call(path)).text();
const idx = (h: string, s: string) => h.indexOf(s);

async function seed() {
  const a = await makeAccount({ name: "Leader Aaa" }), b = await makeAccount({ name: "Leader Bbb" }), c = await makeAccount({ name: "Leader Ccc" }), d = await makeAccount({ name: "Leader Ddd" }), e = await makeAccount({ name: "Leader Eee" });
  const g = { zion: await make(a, "Zion School"), alpha: await make(b, "Alpha School"), clan: await make(c, "Thado Clan"), priv: await make(d, "Secret School"), hid: await make(e, "Hidden School") };
  return { a, b, c, d, e, g };
}

describe("group kinds", () => {
  it("only the leader sets the kind, and an invalid kind is refused", async () => {
    const lead = await makeAccount({ name: "Lead" }), pal = await makeAccount({ name: "Pal" });
    const id = await make(lead, "Some Class");
    const code = (await env.DB.prepare("SELECT code FROM groups WHERE id = ?1").bind(id).first<{ code: string }>())!.code;
    await post("/api/groups/join", pal, { code });
    expect((await pub(id, pal, "school")).status).toBe(403);
    expect((await pub(id, lead, "nonsense")).status).toBe(400);
    expect((await pub(id, lead, "school")).status).toBe(200);
    expect((await env.DB.prepare("SELECT kind FROM groups WHERE id = ?1").bind(id).first<any>()).kind).toBe("school");
    expect((await pub(id, lead)).status).toBe(200); // no kind: unchanged
    expect((await env.DB.prepare("SELECT kind FROM groups WHERE id = ?1").bind(id).first<any>()).kind).toBe("school");
    const mine = await (await call(`/api/groups/${id}`, { headers: { Cookie: lead.cookie }, account: false })).json() as any;
    expect(mine.wall.kind).toBe("school");
  });

  it("the wall filters by kind and has the link row", async () => {
    const s = await seed();
    await pub(s.g.zion, s.a, "school"); await pub(s.g.clan, s.c, "clan"); await pub(s.g.alpha, s.b, "other");
    const all = await text("/groups");
    for (const l of ["/groups?kind=school", "/groups?kind=church", "/groups?kind=clan", "/groups?kind=family", "/groups/schools", "/groups/clans"]) expect(all).toContain(`href="${l}"`);
    expect(all).toContain("Zion School"); expect(all).toContain("Thado Clan"); expect(all).toContain("Alpha School");
    const sch = await text("/groups?kind=school");
    expect(sch).toContain("Zion School"); expect(sch).not.toContain("Thado Clan"); expect(sch).not.toContain("Alpha School");
    expect(await text("/groups?kind=bogus")).toContain("Thado Clan");
    expect(await text("/groups?kind=family")).toContain("No groups have joined the wall yet.");
  });

  it("boards rank by stored totals, or by month, and leave out private and hidden groups", async () => {
    const s = await seed();
    await pub(s.g.zion, s.a, "school", "Call 9876543210 now"); await pub(s.g.alpha, s.b, "school", "Sunday class"); await pub(s.g.hid, s.e, "school");
    await env.DB.prepare("UPDATE groups SET wall_hidden = 1 WHERE id = ?1").bind(s.g.hid).run();
    await post(`/api/groups/${s.g.priv}/wall`, s.d, { public: false, kind: "school" });
    await counts(s.g.zion, 10, 5, 1, 0, 0, 0); await counts(s.g.alpha, 3, 2, 1, 3, 2, 1); await counts(s.g.hid, 99, 99, 99); await counts(s.g.priv, 99, 99, 99);
    const all = await text("/groups/schools");
    expect(idx(all, "Zion School")).toBeGreaterThan(0);
    expect(idx(all, "Zion School")).toBeLessThan(idx(all, "Alpha School"));
    expect(all).toContain("1. Zion School"); expect(all).toContain("2. Alpha School");
    expect(all).toContain("10 verified sentences · 5 recordings · 1 word");
    expect(all).toContain("[number hidden]");
    expect(all).not.toContain("Secret School"); expect(all).not.toContain("Hidden School");
    expect(all).toContain("Groups, not people: every group counts together. Every sentence is checked by a Paite speaker.");
    expect(all).toContain('href="/groups/schools?period=month"');
    const mo = await text("/groups/schools?period=month");
    expect(idx(mo, "Alpha School")).toBeLessThan(idx(mo, "Zion School"));
    expect(mo).toContain("3 verified sentences · 2 recordings · 1 word");
    // ties by name
    await counts(s.g.zion, 3, 2, 1);
    const tie = await text("/groups/schools");
    expect(idx(tie, "Alpha School")).toBeLessThan(idx(tie, "Zion School"));
    // a stored month that is not this month counts as zero this month
    await env.DB.prepare("UPDATE group_counts SET month = '2020-01' WHERE group_id = ?1").bind(s.g.alpha).run();
    expect(idx(await text("/groups/schools?period=month"), "Zion School")).toBeGreaterThan(0);
  });

  it("empty boards say so; clans board lists clans only", async () => {
    expect(await text("/groups/schools")).toContain("No schools have joined yet.");
    expect(await text("/groups/clans")).toContain("No clans have joined yet.");
    expect(await text("/groups/clans")).toContain('href="/learn/group">Start a group');
    const s = await seed();
    await pub(s.g.clan, s.c, "clan"); await pub(s.g.zion, s.a, "school");
    const clans = await text("/groups/clans?period=month");
    expect(clans).toContain("Thado Clan"); expect(clans).not.toContain("Zion School");
  });

  it("one group page: public and visible only; 404 for private, hidden, closed and missing", async () => {
    const s = await seed();
    await pub(s.g.zion, s.a, "school", "Our class"); await pub(s.g.hid, s.e, "school");
    await env.DB.prepare("UPDATE groups SET wall_hidden = 1 WHERE id = ?1").bind(s.g.hid).run();
    await counts(s.g.zion, 4, 3, 2, 1, 1, 1);
    const r = await call(`/groups/${s.g.zion}`);
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain("<h1>Zion School</h1>"); expect(html).toContain("Our class"); expect(html).toContain("School or class");
    expect(html).toContain("1 person"); expect(html).toContain("4 verified sentences · 3 recordings · 2 words"); expect(html).toContain("1 verified sentence · 1 recording · 1 word");
    expect(html).toContain('href="/learn/group">Join with the code from your group leader');
    expect(html).toContain(`<link rel="canonical" href="https://paite.lamkalabs.com/groups/${s.g.zion}">`);
    for (const id of [s.g.priv, s.g.hid, 99999]) { const x = await call(`/groups/${id}`); expect(x.status).toBe(404); expect(await x.text()).not.toContain("Secret School"); }
    expect((await call("/groups/nope")).status).toBe(404);
    await env.DB.prepare("UPDATE groups SET closed_at = 1 WHERE id = ?1").bind(s.g.zion).run();
    expect((await call(`/groups/${s.g.zion}`)).status).toBe(404);
  });

  it("shows no member names or per-person numbers", async () => {
    const s = await seed();
    const pal = await makeAccount({ name: "Palname Person" });
    const code = (await env.DB.prepare("SELECT code FROM groups WHERE id = ?1").bind(s.g.zion).first<{ code: string }>())!.code;
    await post("/api/groups/join", pal, { code });
    await pub(s.g.zion, s.a, "school"); await counts(s.g.zion, 1, 1, 1);
    for (const p of ["/groups", "/groups?kind=school", "/groups/schools", "/groups/schools?period=month", `/groups/${s.g.zion}`]) {
      const h = await text(p);
      expect(h).not.toContain("Palname"); expect(h).not.toContain("Leader Aaa");
      expect(h).toContain("2 people");
    }
  });

  it("is worker-first, in the sitemap (boards only) and renders in the shell", async () => {
    expect(wrangler).toContain('"/groups/*"');
    const sm = await text("/sitemap-pages.xml");
    expect(sm).toContain("/groups/schools"); expect(sm).toContain("/groups/clans"); expect(sm).not.toMatch(/\/groups\/\d/);
    const h = await text("/groups/clans");
    expect(h).toContain("<h1>Clans helping Paite</h1>");
    expect(h).toContain('<link rel="canonical" href="https://paite.lamkalabs.com/groups/clans">');
    expect(h).toContain(dtop("groups"));
  });
});
