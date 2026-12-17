import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import headersFile from "../public/_headers?raw";
import { createApp, SECURITY_HEADERS, withSecurityHeaders } from "../src/index";
import { CSP_HEADER, cspPolicy, PERMISSIONS_POLICY } from "../src/csp";
import { fakeDeps } from "./helpers";

// plan 064: Content-Security-Policy-Report-Only with a per-response nonce, and Permissions-Policy.
const app = createApp(fakeDeps({ now: () => Date.UTC(2026, 11, 17) }));
const pending: Promise<unknown>[] = [];
const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); }, passThroughOnException() {} } as unknown as ExecutionContext;
const get = async (path: string, withCtx = false) => withSecurityHeaders(await app(new Request(`https://paite.lamkalabs.com${path}`), env, withCtx ? ctx : undefined));
const nonceOf = (r: Response) => /'nonce-([^']+)'/.exec(r.headers.get(CSP_HEADER) ?? "")?.[1];
const inline = (html: string) => [...html.matchAll(/<script\b([^>]*)>/gi)].map((m) => m[1]).filter((a) => !/\bsrc=/.test(a));

describe("CSP on worker pages", () => {
  it.each(["/dictionary/water", "/proverbs", "/about"])("%s: header with a nonce on every executable inline script, none on ld+json", async (path) => {
    const r = await get(path);
    expect(r.status).toBe(200);
    const nonce = nonceOf(r)!;
    expect(nonce).toMatch(/^[A-Za-z0-9+/=]{20,}$/);
    expect(r.headers.get(CSP_HEADER)).toBe(cspPolicy(nonce));
    const scripts = inline(await r.text());
    expect(scripts.length).toBeGreaterThan(0);
    for (const a of scripts) {
      if (/ld\+json/.test(a)) expect(a).not.toContain("nonce");
      else expect(a).toContain(`nonce="${nonce}"`);
    }
  });

  it("two requests get different nonces", async () => {
    expect(nonceOf(await get("/about"))).not.toBe(nonceOf(await get("/about")));
  });

  it("the edge-cached word page still gets a fresh nonce on a cache hit", async () => {
    const first = await get("/dictionary/water", true);
    const body1 = await first.text();
    await Promise.all(pending);
    const second = await get("/dictionary/water", true);
    expect(second.headers.get("x-edge-cache")).toBe("hit");
    const body2 = await second.text();
    expect(nonceOf(first)).not.toBe(nonceOf(second));
    for (const a of inline(body2).filter((x) => !/ld\+json/.test(x))) expect(a).toContain(`nonce="${nonceOf(second)}"`);
    expect(body1.replace(/nonce="[^"]*"/g, "")).toBe(body2.replace(/nonce="[^"]*"/g, ""));
  });

  it("a JSON response keeps the four security headers, gets Permissions-Policy, and is not rewritten", async () => {
    const r = await get("/api/word-of-day");
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) expect(r.headers.get(k)).toBe(v);
    expect(r.headers.get("Permissions-Policy")).toBe(PERMISSIONS_POLICY);
    expect(nonceOf(r)).toBeUndefined();
    expect(r.headers.get(CSP_HEADER)).toBe(cspPolicy());
  });
});

describe("static files", () => {
  const pages = import.meta.glob(["../public/**/*.html", "!../public/vendor/**"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
  it("no public page has an executable inline script left", () => {
    const bad: string[] = [];
    for (const [f, s] of Object.entries(pages)) {
      for (const m of s.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
        if (/\bsrc=/.test(m[1]) || /type="application\/ld\+json"/.test(m[1])) continue;
        bad.push(f);
      }
    }
    expect(Object.keys(pages).length).toBeGreaterThan(20);
    expect(bad).toEqual([]);
  });

  it("_headers carries the same header name, policy (without nonce) and Permissions-Policy as the worker", () => {
    expect(headersFile).toContain(`  ${CSP_HEADER}: ${cspPolicy()}\n`);
    expect(headersFile).toContain(`  Permissions-Policy: ${PERMISSIONS_POLICY}\n`);
    expect(headersFile).not.toContain("Content-Security-Policy:");
  });
});

describe("POST /api/csp-report", () => {
  const post = (body: string, type: string, extra: Record<string, string> = {}) =>
    app(new Request("https://paite.lamkalabs.com/api/csp-report", { method: "POST", body, headers: { "content-type": type, ...extra } }), env);
  const legacy = JSON.stringify({ "csp-report": { "document-uri": "https://paite.lamkalabs.com/about?x=1", "violated-directive": "script-src-elem", "blocked-uri": "https://evil.example/x.js?q=1" } });
  const modern = JSON.stringify([{ type: "csp-violation", body: { documentURL: "https://paite.lamkalabs.com/", effectiveDirective: "img-src", blockedURL: "inline" } }]);

  it("answers 204 for both content types", async () => {
    expect((await post(legacy, "application/csp-report")).status).toBe(204);
    expect((await post(modern, "application/reports+json; charset=utf-8")).status).toBe(204);
  });
  it("rejects garbage and oversized bodies without throwing", async () => {
    expect((await post("not json", "application/csp-report")).status).toBe(400);
    expect((await post("{}", "application/csp-report")).status).toBe(400);
    expect((await post(legacy, "text/plain")).status).toBe(400);
    expect((await post("x".repeat(9000), "application/csp-report")).status).toBe(413);
    expect((await post("x".repeat(9000), "application/reports+json", { "content-length": "9000" })).status).toBe(413);
  });
});
