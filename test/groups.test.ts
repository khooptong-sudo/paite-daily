import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import wrangler from "../wrangler.jsonc?raw";
import { newCode, normaliseCode } from "../src/groups";
import { call, fakeDeps, makeAccount, NOW } from "./helpers";

const post = (path: string, who: { cookie: string } | null, body: unknown = {}, headers: Record<string, string> = {}) =>
  call(path, { method: "POST", body: JSON.stringify(body), headers: { ...(who ? { Cookie: who.cookie } : {}), ...headers }, account: false });
const get = (path: string, who: { cookie: string } | null) => call(path, { headers: who ? { Cookie: who.cookie } : {}, account: false });
const make = async (who: { cookie: string }, name = "Family", goal = 100) => ((await (await post("/api/groups", who, { name, goal })).json()) as any).id as number;
const rawCode = async (id: number) => (await env.DB.prepare("SELECT code FROM groups WHERE id = ?1").bind(id).first<{ code: string }>())!.code;
const mkMonth = new Date(NOW).toISOString().slice(0, 7);
const dayIn = (n: number) => `${mkMonth}-${String(n).padStart(2, "0")}`;

describe("groups", () => {
  it("make, join, leave, rejoin", async () => {
    const lead = await makeAccount({ name: "Lead" }), pal = await makeAccount({ name: "Pal" });
    const id = await make(lead);
    const code = await rawCode(id);
    expect(code).toMatch(/^[A-HJKMNP-Z2-9]{8}$/);
    expect((await post("/api/groups/join", pal, { code })).status).toBe(200);
    expect(((await (await get(`/api/groups/${id}`, pal)).json()) as any).memberCount).toBe(2);
    expect((await post(`/api/groups/${id}/leave`, pal)).status).toBe(200);
    expect((await get(`/api/groups/${id}`, pal)).status).toBe(404);
    expect((await post("/api/groups/join", pal, { code })).status).toBe(200);
    expect(((await (await get("/api/groups", pal)).json()) as any).groups).toHaveLength(1);
    expect((await post(`/api/groups/${id}/leave`, lead)).status).toBe(403);
  });

  it("normalises codes", async () => {
    expect(normaliseCode(" abcd-efgh ")).toBe("ABCDEFGH");
    expect(normaliseCode("ABCD-EFG0")).toBeNull();
    expect(newCode()).toMatch(/^[A-HJKMNP-Z2-9]{8}$/);
    const lead = await makeAccount(), pal = await makeAccount();
    const id = await make(lead);
    const c = await rawCode(id);
    expect((await post("/api/groups/join", pal, { code: `${c.slice(0, 4).toLowerCase()} - ${c.slice(4).toLowerCase()}` })).status).toBe(200);
  });

  it("wrong code and rate limit", async () => {
    const pal = await makeAccount();
    const r = await post("/api/groups/join", pal, { code: "ZZZZ-ZZZZ" });
    expect(r.status).toBe(404);
    expect(((await r.json()) as any).message).toBe("No group has that code.");
    for (let i = 0; i < 9; i++) await post("/api/groups/join", pal, { code: "ZZZZ-ZZZZ" });
    expect((await post("/api/groups/join", pal, { code: "ZZZZ-ZZZZ" })).status).toBe(429);
  });

  it("allows 3 open groups; closed ones do not count", async () => {
    const lead = await makeAccount(), pal = await makeAccount();
    const ids = [await make(lead, "A1"), await make(lead, "B2"), await make(lead, "C3")];
    expect((await post("/api/groups", lead, { name: "D4" })).status).toBe(409);
    const j = await post("/api/groups/join", pal, { code: await rawCode(ids[0]) });
    expect(j.status).toBe(200);
    for (const n of ["E5", "F6", "G7"]) await make(pal, n);
    const r = await post("/api/groups/join", pal, { code: await rawCode(ids[1]) });
    expect(r.status).toBe(409);
    expect(((await r.json()) as any).message).toBe("You are in 3 groups already. Leave one to join this one.");
    await post(`/api/groups/${ids[2]}/close`, lead);
    expect((await make(lead, "H8"))).toBeGreaterThan(0);
  });

  it("leader-only actions: member 403, non-member 404", async () => {
    const lead = await makeAccount(), pal = await makeAccount(), out = await makeAccount();
    const id = await make(lead);
    await post("/api/groups/join", pal, { code: await rawCode(id) });
    for (const p of ["", "/code", "/remove", "/close"]) {
      expect((await post(`/api/groups/${id}${p}`, pal, { name: "Hack", writerId: lead.id })).status).toBe(403);
      expect((await post(`/api/groups/${id}${p}`, out, { name: "Hack", writerId: lead.id })).status).toBe(404);
    }
    expect((await get(`/api/groups/${id}`, out)).status).toBe(404);
    expect((await get(`/api/groups/${id}`, null)).status).toBe(401);
    expect((await get("/api/groups", null)).status).toBe(401);
    expect((await post("/api/groups", lead, { name: "Cross" }, { Origin: "https://evil.example" })).status).toBe(403);
  });

  it("new code invalidates the old; leader renames; remove member; close is read-only", async () => {
    const lead = await makeAccount(), pal = await makeAccount(), late = await makeAccount();
    const id = await make(lead);
    const old = await rawCode(id);
    await post("/api/groups/join", pal, { code: old });
    expect((await post(`/api/groups/${id}/code`, lead)).status).toBe(200);
    expect((await rawCode(id))).not.toBe(old);
    expect((await post("/api/groups/join", late, { code: old })).status).toBe(404);
    expect((await post(`/api/groups/${id}`, lead, { name: "Renamed", goal: 5 })).status).toBe(200);
    const v = (await (await get(`/api/groups/${id}`, lead)).json()) as any;
    expect(v).toMatchObject({ name: "Renamed", goal: 5, isLeader: true });
    expect(v.members).toHaveLength(2);
    expect((await get(`/api/groups/${id}`, pal).then((r) => r.json()) as any).members).toBeUndefined();
    expect((await post(`/api/groups/${id}`, lead, { goal: 0 })).status).toBe(400);
    expect((await post(`/api/groups/${id}/remove`, lead, { writerId: pal.id })).status).toBe(200);
    expect((await get(`/api/groups/${id}`, pal)).status).toBe(404);
    expect((await post(`/api/groups/${id}/close`, lead)).status).toBe(200);
    expect((await post(`/api/groups/${id}`, lead, { name: "After" })).status).toBe(409);
    expect((await post("/api/groups/join", late, { code: await rawCode(id) })).status).toBe(404);
    expect((await get(`/api/groups/${id}`, lead)).status).toBe(200);
  });

  it("counts lessons and contributions for current members, this month only", async () => {
    const lead = await makeAccount(), pal = await makeAccount(), gone = await makeAccount();
    const id = await make(lead, "Count", 10);
    await post("/api/groups/join", pal, { code: await rawCode(id) });
    await post("/api/groups/join", gone, { code: await rawCode(id) });
    const ins = (w: number, d: string) => env.DB.prepare("INSERT INTO learn_days (writer_id, day, level) VALUES (?1, ?2, 1)").bind(w, d).run();
    await ins(lead.id, dayIn(1)); await ins(lead.id, dayIn(2)); await ins(pal.id, dayIn(1)); await ins(gone.id, dayIn(1)); await ins(pal.id, "2020-01-01");
    await post(`/api/groups/${id}/leave`, gone);
    const [sid] = (await env.DB.prepare("INSERT INTO sentences (english, english_key, source) VALUES ('x', 'x', 'test') RETURNING id").first<{ id: number }>().then((r) => [r!.id]));
    await env.DB.prepare("INSERT INTO answers (sentence_id, phone_id, paite, register, status, writer_id, created_at) VALUES (?1, 'p', 'a', 'both', 'accepted', ?2, ?3)").bind(sid, pal.id, `${dayIn(3)} 10:00:00`).run();
    await env.DB.prepare("INSERT INTO answers (sentence_id, phone_id, paite, register, status, writer_id, created_at) VALUES (?1, 'p2', 'b', 'both', 'accepted', ?2, '2020-01-01 10:00:00')").bind(sid, pal.id).run();
    const v = (await (await get(`/api/groups/${id}`, pal)).json()) as any;
    expect(v).toMatchObject({ lessons: 3, goal: 10, contributions: 1, memberCount: 2 });
    expect(Object.keys(v)).not.toContain("perMember");
  });
});

describe("/learn/group page", () => {
  it("renders and is worker-first", async () => {
    for (const p of ["/learn/group", "/learn/group/7"]) {
      const res = await call(p, {}, fakeDeps());
      expect(res.status).toBe(200);
      expect(await res.text()).toContain('<script src="/learn-group.js">');
    }
    expect(wrangler).toMatch(/"run_worker_first":[^\]]*"\/learn\/group"[^\]]*"\/learn\/group\/\*"/);
  });
});
