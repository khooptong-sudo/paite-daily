/**
 * Content-Security-Policy (plan 064). Shipped as Report-Only: nothing is blocked, violations are reported to
 * /api/csp-report. To enforce, change CSP_HEADER to "Content-Security-Policy" here and in public/_headers
 * (test/csp.test.ts checks the two agree).
 */
export const CSP_HEADER = "Content-Security-Policy-Report-Only";
export const PERMISSIONS_POLICY = "camera=(), geolocation=(), payment=(), usb=(), microphone=(self), interest-cohort=()";

/** The policy; `nonce` is for worker pages (inline scripts carry it), none for static files. */
export function cspPolicy(nonce?: string): string {
  return [
    "default-src 'self'",
    `script-src 'self'${nonce ? ` 'nonce-${nonce}'` : ""} 'wasm-unsafe-eval' https://challenges.cloudflare.com`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self'",
    "connect-src 'self' https://challenges.cloudflare.com",
    "frame-src https://challenges.cloudflare.com",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
    "report-uri /api/csp-report",
  ].join("; ");
}

function newNonce(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s);
}

/** Adds the policy to a (mutable) response; for HTML, gives each executable inline script a fresh per-response nonce. */
export function applyCsp(out: Response): Response {
  if (/^text\/html/i.test(out.headers.get("content-type") ?? "") && out.body) {
    const nonce = newNonce();
    out.headers.set(CSP_HEADER, cspPolicy(nonce));
    out.headers.delete("content-length");
    const body = new HTMLRewriter().on("script", {
      element(el) {
        if (el.hasAttribute("src")) return;
        const t = el.getAttribute("type");
        if (t === null || t === "module" || t === "text/javascript") el.setAttribute("nonce", nonce);
      },
    }).transform(new Response(out.body)).body;
    return new Response(body, out);
  }
  out.headers.set(CSP_HEADER, cspPolicy());
  return out;
}

let windowStart = 0, logged = 0;
const MAX_BODY = 8192;
const word = (v: unknown, n = 60) => (typeof v === "string" ? v.replace(/[^\w:.\-'/ ]/g, "").slice(0, n) : "");
const origin = (v: unknown) => { try { return new URL(String(v)).origin; } catch { return word(v, 20); } };
const path = (v: unknown) => { try { return new URL(String(v)).pathname.slice(0, 100); } catch { return ""; } };

/** POST /api/csp-report: 204, never stored (D1 reads and writes cost); one compact log line, at most ~20 per isolate per minute. */
export async function handleCspReport(req: Request, now: number): Promise<Response> {
  const type = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "application/csp-report" && type !== "application/reports+json") return new Response(null, { status: 400 });
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return new Response(null, { status: 413 });
  const buf = await req.arrayBuffer();
  if (buf.byteLength > MAX_BODY) return new Response(null, { status: 413 });
  let j: any;
  try { j = JSON.parse(new TextDecoder().decode(buf)); } catch { return new Response(null, { status: 400 }); }
  const r = Array.isArray(j) ? j[0]?.body : j?.["csp-report"];
  if (!r || typeof r !== "object") return new Response(null, { status: 400 });
  if (now - windowStart > 60_000) { windowStart = now; logged = 0; }
  if (logged < 20) {
    logged++;
    console.log(`csp ${word(r.effectiveDirective ?? r["effective-directive"] ?? r["violated-directive"] ?? r.violatedDirective, 40)} blocked=${origin(r.blockedURL ?? r["blocked-uri"])} doc=${path(r.documentURL ?? r["document-uri"])}`);
  }
  return new Response(null, { status: 204 });
}
