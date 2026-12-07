import { hashIp } from "./apply";
import { accountCookie, accountForIdentity, cleanName, createSession, safeEq, safeNext, whatsappOn } from "./accounts";
import { SESSION_MS, accountSession, hex, randomToken, readCookieNamed, sha256 } from "./login";
import { limited, note } from "./writings";
import { json, type Deps, type Env } from "./types";

/**
 * Sign in with WhatsApp (plan 043 part B). The browser gets a one-time code and keeps a random token in a cookie;
 * the person sends the code to our WhatsApp number; Meta's webhook confirms it with their phone number; the page,
 * polling /auth/whatsapp/status with the cookie, then gets the account. The phone number is never shown or put in a URL.
 */
const MIN = 60_000;
const WA_COOKIE = "__Host-paite_wa";
const WA_MS = 10 * MIN;
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0, O, 1, I, L
const enc = new TextEncoder();
const waCookie = (v: string, maxAge: number) => `${WA_COOKIE}=${v}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;

function newCode(): string {
  let out = "";
  while (out.length < 6) for (const b of crypto.getRandomValues(new Uint8Array(12))) if (b < 248 && out.length < 6) out += ALPHABET[b % ALPHABET.length];
  return out;
}

async function sign(secret: string, body: ArrayBuffer): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(new Uint8Array(await crypto.subtle.sign("HMAC", key, body)));
}

type Message = { from?: unknown; type?: unknown; text?: { body?: unknown } };
type Value = { messages?: Message[]; contacts?: { wa_id?: unknown; profile?: { name?: unknown } }[] };

async function confirm(env: Env, text: string, phone: string, name: string | null, now: number): Promise<boolean> {
  const seen = new Set<string>();
  for (const m of text.toUpperCase().matchAll(/(?<![A-Z0-9])[A-Z0-9]{6}(?![A-Z0-9])/g)) {
    if (seen.size >= 5 || seen.has(m[0])) continue;
    seen.add(m[0]);
    const r = await env.DB.prepare("UPDATE wa_logins SET phone = ?2, profile_name = ?3, confirmed_at = ?4 WHERE code = ?1 AND confirmed_at IS NULL AND used_at IS NULL AND expires_at > ?4 RETURNING code").bind(m[0], phone, name, now).first();
    if (r) return true;
  }
  return false;
}

async function reply(env: Env, f: typeof fetch, to: string): Promise<void> {
  try {
    await f(`https://graph.facebook.com/v19.0/${encodeURIComponent(env.WHATSAPP_PHONE_ID!)}/messages`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${env.WHATSAPP_TOKEN}` },
      body: JSON.stringify({ messaging_product: "whatsapp", to, type: "text", text: { body: "You are signed in to Paite Daily." } }) });
  } catch { /* the sign-in does not depend on the reply */ }
}

export async function handleWhatsapp(req: Request, env: Env, deps: Deps, ctx?: ExecutionContext): Promise<Response> {
  const url = new URL(req.url), now = deps.now();
  if (!whatsappOn(env)) return json({ error: "off" }, 404);

  if (url.pathname === "/auth/whatsapp/webhook") {
    if (req.method === "GET") {
      const ok = url.searchParams.get("hub.mode") === "subscribe" && safeEq(url.searchParams.get("hub.verify_token") ?? "", env.WHATSAPP_VERIFY_TOKEN!);
      return ok ? new Response(url.searchParams.get("hub.challenge") ?? "", { headers: { "content-type": "text/plain" } }) : new Response("forbidden", { status: 403 });
    }
    if (req.method !== "POST") return json({ error: "not_found" }, 404);
    const raw = await req.arrayBuffer();
    const sig = req.headers.get("X-Hub-Signature-256") ?? "";
    if (raw.byteLength > 512_000 || !sig.startsWith("sha256=") || !safeEq(sig.slice(7), await sign(env.WHATSAPP_APP_SECRET!, raw))) return new Response("bad signature", { status: 401 });
    try {
      const body = JSON.parse(new TextDecoder().decode(raw)) as { entry?: { changes?: { value?: Value }[] }[] };
      for (const e of Array.isArray(body.entry) ? body.entry : []) for (const c of Array.isArray(e.changes) ? e.changes : []) {
        const v = c.value ?? {};
        for (const m of Array.isArray(v.messages) ? v.messages : []) {
          const text = m.type === "text" && typeof m.text?.body === "string" ? m.text.body.slice(0, 500) : "";
          const from = typeof m.from === "string" ? m.from.replace(/\D/g, "") : "";
          if (!text || !/^\d{6,15}$/.test(from)) continue;
          const contact = (v.contacts ?? []).find((x) => x.wa_id === from) ?? (v.contacts ?? [])[0];
          if (await confirm(env, text, from, cleanName(contact?.profile?.name), now) && env.WHATSAPP_TOKEN && env.WHATSAPP_PHONE_ID) {
            const p = reply(env, deps.fetch ?? fetch, from);
            if (ctx) ctx.waitUntil(p); else await p;
          }
        }
      }
    } catch { /* a message we cannot read is ignored; Meta still gets 200 */ }
    return new Response("ok");
  }

  if (url.pathname === "/auth/whatsapp/start" && req.method === "POST") {
    const key = `wa-ip:${await hashIp(req.headers.get("CF-Connecting-IP") ?? "unknown", env.SESSION_SECRET)}`;
    if (await limited(env, key, 10, 15 * MIN, now)) return json({ error: "rate_limited" }, 429);
    await note(env, [key], now);
    const b = (await req.json().catch(() => ({}))) as { next?: unknown; connect?: unknown };
    let writerId: number | null = null;
    if (b.connect === true) {
      writerId = (await accountSession(req, env, now))?.writerId ?? null;
      if (writerId === null) return json({ error: "signin" }, 401);
    }
    const token = randomToken();
    await env.DB.prepare("DELETE FROM wa_logins WHERE expires_at <= ?1").bind(now).run();
    for (let i = 0; i < 8; i++) {
      const code = newCode();
      try {
        await env.DB.prepare("INSERT INTO wa_logins (code, browser_hash, next, connect_writer_id, created_at, expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)").bind(code, await sha256(token), safeNext(b.next), writerId, now, now + WA_MS).run();
      } catch { continue; } // that code is taken: try another
      const link = `https://wa.me/${env.WHATSAPP_NUMBER!.replace(/\D/g, "")}?text=${encodeURIComponent("Paite Daily sign-in code: " + code)}`;
      const res = json({ code, link });
      res.headers.set("Set-Cookie", waCookie(token, WA_MS / 1000));
      return res;
    }
    return json({ error: "busy" }, 503);
  }

  if (url.pathname === "/auth/whatsapp/status" && req.method === "GET") {
    const token = readCookieNamed(req, WA_COOKIE);
    if (!token || !/^[0-9a-f]{64}$/.test(token)) return json({ error: "no_browser", state: "expired" }, 403);
    const hash = await sha256(token);
    const row = await env.DB.prepare("SELECT code, expires_at, confirmed_at, used_at FROM wa_logins WHERE browser_hash = ?1 ORDER BY created_at DESC LIMIT 1").bind(hash).first<{ code: string; expires_at: number; confirmed_at: number | null; used_at: number | null }>();
    if (!row || row.used_at || row.expires_at <= now) return json({ state: "expired" });
    if (!row.confirmed_at) return json({ state: "waiting" });
    // Marking it used and reading it is one statement, so two polls cannot both take the sign-in.
    const got = await env.DB.prepare("UPDATE wa_logins SET used_at = ?3 WHERE code = ?1 AND browser_hash = ?2 AND used_at IS NULL AND confirmed_at IS NOT NULL RETURNING phone, profile_name, next, connect_writer_id")
      .bind(row.code, hash, now).first<{ phone: string; profile_name: string | null; next: string | null; connect_writer_id: number | null }>();
    if (!got) return json({ state: "expired" });
    const id = await accountForIdentity(env, "whatsapp", { subject: "+" + got.phone, email: null, name: cleanName(got.profile_name) }, now, got.connect_writer_id);
    const res = id === "blocked" || id === "taken" ? json({ state: id }) : json({ state: "done", next: safeNext(got.next) });
    if (typeof id === "number" && got.connect_writer_id === null) res.headers.append("Set-Cookie", accountCookie(await createSession(env, id, now), SESSION_MS / 1000));
    res.headers.append("Set-Cookie", waCookie("", 0));
    return res;
  }
  return json({ error: "not_found" }, 404);
}
