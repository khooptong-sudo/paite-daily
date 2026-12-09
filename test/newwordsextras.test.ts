import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { call, fakeDeps, makeAccount } from "./helpers";
import migration from "../migrations/0075_new_words.sql?raw";

const REV = "rev@example.org", OWNER = "owner@example.org";
const rev = (email = REV) => fakeDeps({ verifyReviewer: async () => email });
const user = (name: string) => makeAccount({ name, email: `${name.replace(/\W/g, "").toLowerCase()}@example.org` });
const post = (cookie: string | null, path: string, body: unknown) => call(path, { method: "POST", account: cookie ?? false, headers: cookie ? { Cookie: cookie } : {}, body: JSON.stringify(body) });
const rv = (path: string, body?: unknown, email = REV) => call(`/review/api/new-words/${path}`, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }, rev(email));
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82, 1, 2, 3, 4]);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 1, 1, 1, 1]);
const upload = (cookie: string | null, thing: number, bytes: BodyInit, rights = true, type = "image/png") =>
  call(`/api/new-words/picture?thingId=${thing}${rights ? "&rights=1" : ""}`, { method: "POST", account: cookie ?? false, headers: cookie ? { Cookie: cookie, "content-type": type } : { "content-type": type }, body: bytes });
const list = async () => (await (await call("/api/new-words")).json<{ things: any[] }>()).things;
const listFor = async (cookie: string) => (await (await call("/api/new-words", { headers: { Cookie: cookie } })).json<{ things: any[] }>()).things;
let charger: number;

beforeEach(async () => {
  await env.DB.prepare(migration.slice(migration.indexOf("INSERT INTO nw_things"))).run();
  charger = (await env.DB.prepare("SELECT id FROM nw_things WHERE english = 'Charger'").first<{ id: number }>())!.id;
  await env.DB.prepare("INSERT OR IGNORE INTO reviewers (email, name, added_by) VALUES (?1, 'Rev', 'o')").bind(REV).run();
});
const comment = (cookie: string | null, body: unknown, thingId = charger) => post(cookie, "/api/new-words/comment", { thingId, ...(body as object) });
const lastId = async (t: string) => (await env.DB.prepare(`SELECT max(id) AS id FROM ${t}`).first<{ id: number }>())!.id;
const keyOf = async (id: number) => (await env.DB.prepare("SELECT r2_key FROM nw_pictures WHERE id = ?1").bind(id).first<{ r2_key: string }>())!.r2_key;

describe("comments", () => {
  it("need an account, 2 to 500 letters, and an open thing", async () => {
    expect((await comment(null, { body: "Nice" })).status).toBe(401);
    const a = await user("Cee One");
    expect((await comment(a.cookie, { body: "x" })).status).toBe(400);
    expect((await comment(a.cookie, { body: "x".repeat(501) })).status).toBe(400);
    expect((await comment(a.cookie, { body: "Nice" }, 999999)).status).toBe(404);
    expect((await comment(a.cookie, { body: "xx" })).status).toBe(200);
    expect((await comment(a.cookie, { body: "x".repeat(500) })).status).toBe(200);
  });
  it("allow ten a day", async () => {
    const a = await user("Cee Two");
    for (let i = 0; i < 10; i++) expect((await comment(a.cookie, { body: "Comment " + i })).status).toBe(200);
    expect((await comment(a.cookie, { body: "One more" })).status).toBe(429);
  });
  it("are public only once approved, with the name only when shown, and hide contacts", async () => {
    const a = await user("Show Name"), b = await user("Hide Name");
    await comment(a.cookie, { body: "Call 9876543210 for one", showName: true });
    await comment(b.cookie, { body: "Works well", showName: false });
    const ids = (await env.DB.prepare("SELECT id FROM nw_comments ORDER BY id").all<{ id: number }>()).results.map((r) => r.id);
    let t = JSON.stringify(await list());
    expect(t).not.toContain("Works well"); expect(t).not.toContain("Show Name");
    // the writer sees their own, marked pending
    const mine = (await listFor(b.cookie)).find((x) => x.id === charger).comments;
    expect(mine).toEqual([expect.objectContaining({ body: "Works well", pending: true, mine: true })]);
    expect((await rv("comment/decide", { id: ids[0], action: "open" })).status).toBe(200);
    expect((await rv("comment/decide", { id: ids[1], action: "open" })).status).toBe(200);
    t = JSON.stringify(await list());
    expect(t).toContain("Show Name"); expect(t).not.toContain("Hide Name"); expect(t).toContain("Works well");
    expect(t).toContain("[number hidden]"); expect(t).not.toContain("9876543210");
    const cs = (await list()).find((x) => x.id === charger).comments;
    expect(cs.map((c: any) => c.id)).toEqual(ids); // oldest first
  });
  it("can be withdrawn by their writer while pending, not by others", async () => {
    const a = await user("Wee One"), b = await user("Wee Two");
    await comment(a.cookie, { body: "Hello there" });
    const id = await lastId("nw_comments");
    expect((await post(b.cookie, `/api/new-words/comment/${id}/withdraw`, {})).status).toBe(404);
    expect((await post(a.cookie, `/api/new-words/comment/${id}/withdraw`, {})).status).toBe(200);
    expect((await env.DB.prepare("SELECT status FROM nw_comments WHERE id = ?1").bind(id).first<any>()).status).toBe("withdrawn");
    expect(JSON.stringify(await listFor(a.cookie))).not.toContain("Hello there");
    expect((await rv("comment/decide", { id, action: "open" })).status).toBe(404);
  });
  it("review: reviewer only, reject then undo, own comments go to another reviewer", async () => {
    const a = await user("Rev Writer");
    await comment(a.cookie, { body: "A fine remark" });
    const id = await lastId("nw_comments");
    expect((await call("/review/api/new-words/comment/decide", { method: "POST", body: JSON.stringify({ id, action: "open" }) })).status).toBe(401);
    expect((await call("/review/api/new-words/queue", {})).status).toBe(401);
    const q = await (await rv("queue")).json<any>();
    expect(q.comments).toEqual([expect.objectContaining({ id, status: "pending", body: "A fine remark" })]);
    expect((await rv("comment/decide", { id, action: "reject", note: "off topic" })).status).toBe(200);
    expect(JSON.stringify(await list())).not.toContain("A fine remark");
    expect((await rv("comment/undo", { id })).status).toBe(200);
    expect((await env.DB.prepare("SELECT status FROM nw_comments WHERE id = ?1").bind(id).first<any>()).status).toBe("pending");
    // a reviewer's own comment is not theirs to decide
    const r = await makeAccount({ name: "Rev Self", email: REV });
    await comment(r.cookie, { body: "My own words" });
    const own = await lastId("nw_comments");
    expect((await rv("comment/decide", { id: own, action: "open" })).status).toBe(409);
    expect((await rv("comment/decide", { id: own, action: "open" }, OWNER)).status).toBe(200);
    expect(await (await rv("waiting")).json()).toEqual({ n: 1 });
  });
});

describe("pictures", () => {
  it("need an account, the rights box, a real image (magic bytes) and under 2 MB", async () => {
    expect((await upload(null, charger, PNG)).status).toBe(401);
    const a = await user("Pic One");
    expect((await upload(a.cookie, charger, PNG, false)).status).toBe(400);
    const txt = await upload(a.cookie, charger, new TextEncoder().encode("this is not a picture at all, just text"), true, "image/png");
    expect(txt.status).toBe(400); expect((await txt.json<any>()).error).toBe("bad_image");
    expect((await upload(a.cookie, charger, new Uint8Array(2 * 1024 * 1024 + 1).fill(1))).status).toBe(413);
    const big = new Uint8Array(2 * 1024 * 1024 + 1); big.set(PNG);
    expect((await upload(a.cookie, charger, big)).status).toBe(413);
    expect((await upload(a.cookie, 999999, PNG)).status).toBe(404);
    expect((await upload(a.cookie, charger, PNG)).status).toBe(200);
    expect((await upload(a.cookie, charger, JPG, true, "text/plain")).status).toBe(200); // the bytes decide, not the header
    expect((await env.DB.prepare("SELECT mime FROM nw_pictures ORDER BY id").all<any>()).results.map((r) => r.mime)).toEqual(["image/png", "image/jpeg"]);
  });
  it("allow three a day", async () => {
    const a = await user("Pic Two");
    for (let i = 0; i < 3; i++) expect((await upload(a.cookie, charger, PNG)).status).toBe(200);
    expect((await upload(a.cookie, charger, PNG)).status).toBe(429);
  });
  it("are not public until approved, and 404 again after a reject (the object is deleted)", async () => {
    const a = await user("Pic Three");
    await upload(a.cookie, charger, PNG);
    const id = await lastId("nw_pictures"), key = await keyOf(id);
    expect(key).toMatch(new RegExp(`^nw/${charger}/`));
    expect((await call(`/img/nw/${id}`)).status).toBe(404);
    expect((await list()).find((x) => x.id === charger).picture).toBeNull();
    expect((await call(`/review/api/new-words/pictures/${id}/image`)).status).toBe(401);
    const prev = await rv(`pictures/${id}/image`);
    expect(prev.status).toBe(200); expect(new Uint8Array(await prev.arrayBuffer())).toEqual(PNG);
    expect((await rv("picture/decide", { id, action: "open" })).status).toBe(200);
    const pub = await call(`/img/nw/${id}`);
    expect(pub.status).toBe(200);
    expect(pub.headers.get("content-type")).toBe("image/png");
    expect(pub.headers.get("cache-control")).toBe("public, max-age=3600");
    expect((await list()).find((x) => x.id === charger).picture).toBe(id);
    expect((await rv("picture/decide", { id, action: "reject", note: "blurry" })).status).toBe(200);
    expect((await call(`/img/nw/${id}`)).status).toBe(404);
    expect(await env.AUDIO.get(key)).toBeNull();
    expect((await rv("picture/undo", { id })).status).toBe(404); // no undo of a reject
    expect((await rv(`pictures/${id}/image`)).status).toBe(404);
  });
  it("the newest approved picture shows; undo of an approval makes it private; withdraw deletes the object", async () => {
    const a = await user("Pic Four");
    await upload(a.cookie, charger, PNG); const one = await lastId("nw_pictures");
    await upload(a.cookie, charger, JPG); const two = await lastId("nw_pictures");
    await rv("picture/decide", { id: one, action: "open" }); await rv("picture/decide", { id: two, action: "open" });
    expect((await list()).find((x) => x.id === charger).picture).toBe(two);
    expect((await rv("picture/undo", { id: two })).status).toBe(200);
    expect((await call(`/img/nw/${two}`)).status).toBe(404);
    expect((await list()).find((x) => x.id === charger).picture).toBe(one);
    const key = await keyOf(one);
    const b = await user("Pic Other");
    expect((await post(b.cookie, `/api/new-words/picture/${one}/withdraw`, {})).status).toBe(404);
    expect((await post(a.cookie, `/api/new-words/picture/${one}/withdraw`, {})).status).toBe(200);
    expect(await env.AUDIO.get(key)).toBeNull();
    expect((await call(`/img/nw/${one}`)).status).toBe(404);
  });
  it("review routes need a reviewer, and /mine lists the writer's own", async () => {
    const a = await user("Pic Five");
    await upload(a.cookie, charger, PNG); await comment(a.cookie, { body: "Nice one" });
    expect((await call("/review/api/new-words/waiting")).status).toBe(401);
    expect((await call("/review/api/new-words/picture/decide", { method: "POST", body: JSON.stringify({ id: 1, action: "open" }) })).status).toBe(401);
    const m = await (await call("/api/new-words/mine", { headers: { Cookie: a.cookie } })).json<any>();
    expect(m.pictures).toEqual([expect.objectContaining({ english: "Charger", status: "pending" })]);
    expect(m.comments).toEqual([expect.objectContaining({ body: "Nice one", status: "pending" })]);
    expect(await (await rv("waiting")).json()).toEqual({ n: 2 });
    expect((await (await rv("queue")).json<any>()).pictures).toHaveLength(1);
  });
});
