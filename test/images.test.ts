import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { call, fakeDeps, NOW } from "./helpers";

// Pictures in long-form writing (src/images.ts, plans/editor-v2.md phase 3).
const REV = "rev@example.org";
const PW = "correct horse battery";
const mails: { to: string; text: string }[] = [];
const saved = { a: env.ALERT_EMAIL };
beforeEach(() => { mails.length = 0; env.ALERT_EMAIL = { send: async (m: { to: string; text: string }) => { mails.push(m); return {}; } } as unknown as SendEmail; });
afterEach(() => { env.ALERT_EMAIL = saved.a; });

const deps = (reviewer: string | null = REV) => fakeDeps({ now: () => NOW, verifyReviewer: async () => reviewer });
const post = (path: string, body: unknown, cookie?: string, d = deps()) =>
  call(path, { method: "POST", headers: { "CF-Connecting-IP": "1.1.1.1", ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) }, d);
const ck = (r: Response) => (r.headers.get("Set-Cookie") ?? "").split(";")[0];
async function writer(email: string) {
  const r = await post("/write/api/signup", { email, name: "Ada Writer", password: PW, turnstileToken: "t" });
  const token = mails.filter((m) => m.to === email).at(-1)!.text.match(/#verify=([0-9a-f]{64})/)![1];
  await post("/write/api/verify", { token });
  return ck(r);
}
const webp = (n = 2000) => { const b = new Uint8Array(n).fill(7); b.set([..."RIFF"].map((c) => c.charCodeAt(0)), 0); b.set([..."WEBP"].map((c) => c.charCodeAt(0)), 8); return b; };
const jpeg = (n = 2000) => { const b = new Uint8Array(n).fill(7); b.set([0xff, 0xd8, 0xff, 0xe0], 0); return b; };
const upload = (path: string, body: BodyInit, type: string, cookie?: string, d = deps()) =>
  call(path, { method: "POST", headers: { "content-type": type, "CF-Connecting-IP": "1.1.1.1", ...(cookie ? { Cookie: cookie } : {}) }, body }, d);
const view = (id: string, cookie?: string, d = deps(null)) => call(`/img/${id}`, cookie ? { headers: { Cookie: cookie } } : {}, d);

describe("picture uploads", () => {
  it("a signed-in writer uploads WebP or JPEG and gets an id", async () => {
    const cookie = await writer("pic1@example.org");
    const r = await upload("/write/api/img", webp(), "image/webp", cookie);
    expect(r.status).toBe(200);
    const { id } = await r.json<{ id: string }>();
    expect(id).toMatch(/^[a-z0-9]{20}$/);
    expect(await env.WIKI_FILES.get(`pieces/${id}`)).not.toBeNull();
    const row = await env.DB.prepare("SELECT uploader, type, size FROM piece_images WHERE id = ?1").bind(id).first<{ uploader: string; type: string; size: number }>();
    expect(row!.uploader).toMatch(/^w:\d+$/);
    expect(row!.type).toBe("image/webp");
    expect((await upload("/write/api/img", jpeg(), "image/jpeg", cookie)).status).toBe(200);
  });
  it("refuses strangers, wrong types, fake files and big files", async () => {
    expect((await upload("/write/api/img", webp(), "image/webp")).status).toBe(401);
    const cookie = await writer("pic2@example.org");
    expect((await upload("/write/api/img", webp(), "image/png", cookie)).status).toBe(400);
    expect((await upload("/write/api/img", jpeg(), "image/webp", cookie)).status).toBe(400);
    expect((await upload("/write/api/img", new TextEncoder().encode("<svg onload=x>"), "image/webp", cookie)).status).toBe(400);
    expect((await upload("/write/api/img", webp(3 * 1024 * 1024 + 10), "image/webp", cookie)).status).toBe(413);
  });
  it("a reviewer uploads too; a non-reviewer cannot", async () => {
    expect((await upload("/review/api/img", webp(), "image/webp")).status).toBe(200);
    expect((await upload("/review/api/img", webp(), "image/webp", undefined, deps(null))).status).toBe(401);
  });
});

describe("who can see a picture", () => {
  it("only the uploader and reviewers see it until a published piece uses it; then everyone", async () => {
    const cookie = await writer("pic3@example.org");
    const other = await writer("pic4@example.org");
    const { id } = await (await upload("/write/api/img", webp(), "image/webp", cookie)).json<{ id: string }>();
    expect((await view(id)).status).toBe(404);
    expect((await view(id, other)).status).toBe(404);
    const own = await view(id, cookie);
    expect(own.status).toBe(200);
    expect(own.headers.get("cache-control")).toBe("private, no-store");
    expect(own.headers.get("content-type")).toBe("image/webp");
    expect((await view(id, undefined, deps(REV))).status).toBe(200);
    // Write a piece that uses it, submit, approve: now it is public and cacheable.
    const piece = (await (await post("/write/api/piece/save", { kind: "article", title: "River", body: `Intro\n\n![The river](img:${id} "Photo: Ada")`, lang: "en" }, cookie)).json<{ id: number }>()).id;
    expect((await post("/write/api/piece/submit", { id: piece, agree: true }, cookie)).status).toBe(200);
    expect((await view(id)).status).toBe(404);
    expect((await post("/review/api/writings/decide", { id: piece, decision: "approve" })).status).toBe(200);
    const pub = await view(id);
    expect(pub.status).toBe(200);
    expect(pub.headers.get("cache-control")).toBe("public, max-age=86400");
    expect(pub.headers.get("x-content-type-options")).toBe("nosniff");
    const page = await (await call(`/writings/${(await env.DB.prepare("SELECT slug FROM writings WHERE id = ?1").bind(piece).first<{ slug: string }>())!.slug}`, {}, deps(null))).text();
    expect(page).toContain(`<img src="/img/${id}" alt="The river"`);
    expect(page).toContain('<span class="credit">Photo: Ada</span>');
  });
  it("unknown and malformed ids are not found", async () => {
    expect((await view("abcdefghijklmnopqrst")).status).toBe(404);
    expect((await call("/img/../../secret", {}, deps(null))).status).toBe(404);
  });
});
