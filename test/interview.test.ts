import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { call } from "./helpers";
import { dtop } from "../src/dtop";
import { PROMPTS } from "../public/record/prompts.js";
import wrangler from "../wrangler.jsonc?raw";

const PW = "correct horse battery";
const saved = env.ALERT_EMAIL;
beforeEach(() => { env.ALERT_EMAIL = { send: async () => ({}) } as unknown as SendEmail; });
afterEach(() => { env.ALERT_EMAIL = saved; });

async function writer(email: string) {
  const r = await call("/write/api/signup", { method: "POST", headers: { "CF-Connecting-IP": "1.1.1." + Math.floor(Math.random() * 200) }, body: JSON.stringify({ email, name: "Ada Writer", password: PW, turnstileToken: "x" }) });
  return (r.headers.get("Set-Cookie") ?? "").split(";")[0];
}
const wpost = (cookie: string, path: string, body: unknown) => call("/write/api/" + path, { method: "POST", headers: { Cookie: cookie }, body: JSON.stringify(body) });
const hex = async (b: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", b))].map((x) => x.toString(16).padStart(2, "0")).join("");
const FORM = { speakerName: "Pu Thang", village: "Lamka", language: "pck", consent: "open", showName: true, agree: true };
async function recording(cookie: string, consent = "open", parts = 2) {
  const id = (await (await wpost(cookie, "oral", { ...FORM, consent })).json<{ id: number }>()).id;
  for (let n = 1; n <= parts; n++) {
    const body = new Uint8Array(500).fill(n);
    expect((await call(`/write/api/oral/${id}/seg/${n}`, { method: "PUT", body, headers: { Cookie: cookie, "content-type": "audio/webm", "X-Sha256": await hex(body), "X-Duration": "60000" } })).status).toBe(200);
  }
  return id;
}
const part = (cookie: string | null, id: number, n: number | string) => call(`/write/api/oral/${id}/part/${n}`, { headers: cookie ? { Cookie: cookie } : {} });

describe("/interview page", () => {
  it("renders with dtop, fonts, print button, recorder link and the prompts module; is worker-first", async () => {
    const r = await call("/interview");
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain(dtop("interview"));
    expect(html).toContain("<h1>Interview your grandparent</h1>");
    for (const f of ["youngserif-latin", "instrumentserif-italic-latin", "inter-latin"]) expect(html).toContain(`<link rel="preload" href="/fonts/${f}.woff2" as="font" type="font/woff2" crossorigin>`);
    expect(html).toContain('id="iv-print"');
    expect(html).toContain('href="/record/"');
    expect(html).toContain('<script type="module" src="/interview.js">');
    expect(wrangler).toContain('"/interview"');
  });
  it("has no Paite text of its own", async () => {
    const html = await (await call("/interview")).text();
    for (const p of PROMPTS) expect(html).not.toContain(p.pck);
  });
  it("dtop carries the link in both menus, with a New badge", () => {
    const h = dtop("");
    expect(/<div class="dtop-pop">[^]*?<\/div>/.exec(h)![0]).toContain('href="/interview"');
    expect(/<nav class="dtop-sheet"[^]*?<\/nav>/.exec(h)![0]).toContain('<a href="/interview"><b>Interview a grandparent<span class="dtop-new">New</span>');
  });
  it("/record/, /learn and /elder link to it", async () => {
    expect(await (await call("/learn")).text()).toContain('href="/interview"');
    expect(await (await call("/elder")).text()).toContain('href="/interview"');
    const rec = await env.ASSETS.fetch("https://x/record/");
    expect(await rec.text()).toContain('href="/interview"');
  });
});

describe("owner playback", () => {
  it("the uploader hears every part, in any status but withdrawn, with no-store", async () => {
    const c = await writer("ada@example.org");
    for (const consent of ["open", "archive"]) {
      const id = await recording(c, consent);
      for (const n of [1, 2]) {
        const r = await part(c, id, n);
        expect(r.status).toBe(200);
        expect(r.headers.get("cache-control")).toBe("private, no-store");
        expect((await r.arrayBuffer()).byteLength).toBe(500);
      }
      expect((await wpost(c, `oral/${id}/done`, { segments: 2, durationMs: 120_000, marks: [] })).status).toBe(200);
      expect((await part(c, id, 1)).status).toBe(200); // pending
      expect((await part(c, id, 3)).status).toBe(404);
      expect((await part(c, id, "x")).status).toBe(404);
      expect((await part(c, id, 0)).status).toBe(404);
    }
  });
  it("another writer gets 404, signed out is refused, withdrawn is 404", async () => {
    const a = await writer("ada@example.org"), b = await writer("bob@example.org");
    const id = await recording(a);
    expect((await part(b, id, 1)).status).toBe(404);
    expect([401, 404]).toContain((await part(null, id, 1)).status);
    expect((await part(a, id, 1)).status).toBe(200);
    expect((await wpost(a, `oral/${id}/withdraw`, {})).status).toBe(200);
    expect((await part(a, id, 1)).status).toBe(404);
  });
});
