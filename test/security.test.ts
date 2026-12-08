import { describe, expect, it } from "vitest";
import { SECURITY_HEADERS, withSecurityHeaders } from "../src/index";

describe("security headers", () => {
  it("adds every header to a normal response", () => {
    const r = withSecurityHeaders(new Response("ok", { headers: { "content-type": "text/html" } }));
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) expect(r.headers.get(k)).toBe(v);
    expect(r.headers.get("content-type")).toBe("text/html");
  });

  it("works on immutable redirect responses and keeps the status and location", () => {
    const r = withSecurityHeaders(Response.redirect("https://paite.lamkalabs.com/dictionary/tui", 301));
    expect(r.status).toBe(301);
    expect(r.headers.get("location")).toBe("https://paite.lamkalabs.com/dictionary/tui");
    expect(r.headers.get("X-Frame-Options")).toBe("SAMEORIGIN");
  });

  it("does not override a stricter header a route already set", () => {
    const r = withSecurityHeaders(new Response(null, { status: 302, headers: { "Referrer-Policy": "no-referrer" } }));
    expect(r.headers.get("Referrer-Policy")).toBe("no-referrer");
  });
});
