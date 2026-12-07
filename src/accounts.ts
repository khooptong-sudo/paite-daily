import { hashIp } from "./apply";
import { esc } from "./contributors";
import { ADMIN_COOKIE, COOKIE, ITERATIONS, SESSION_MS, WRITER_COOKIE, accountSession, hex, pbkdf2, randomToken, readCookieNamed, sameBytes, sha256 } from "./login";
import { limited, note, slugify } from "./writings";
import { json, type Deps, type Env } from "./types";

/**
 * One account (plan 043): the writers row. Sign-in with Google or Facebook (server-side code flow),
 * the account helpers the older reviewer and admin sign-in now share, and account deletion.
 * Session and link tokens are random; only their SHA-256 is stored. Nothing here logs a secret or a token.
 */
const MIN = 60_000;
const enc = new TextEncoder();
const OAUTH_COOKIE = "__Host-paite_oauth";
const OAUTH_MS = 10 * MIN;
const PROVIDERS = ["google", "facebook"] as const;
type Provider = (typeof PROVIDERS)[number];

/** Same-site paths only. Anything else (other sites, "//x", "/\x", control characters that browsers strip) becomes "/". */
export function safeNext(v: unknown): string {
  if (typeof v !== "string" || v.length > 300 || !v.startsWith("/") || v.startsWith("//") || v.startsWith("/\\") || /[\u0000-\u001F\u007F\\]/.test(v)) return "/";
  return v;
}

/** Constant-time string comparison. */
export const safeEq = (a: string, b: string) => sameBytes(enc.encode(a), enc.encode(b));

const b64url = (buf: ArrayBuffer | Uint8Array) => {
  let bin = "";
  for (const b of new Uint8Array(buf as ArrayBuffer)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const unb64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

// ---- the account cookie and its sessions
export const accountCookie = (token: string, maxAge: number) => `${WRITER_COOKIE}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;

export async function createSession(env: Env, writerId: number, now: number): Promise<string> {
  const token = randomToken();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM writer_sessions WHERE expires_at <= ?1").bind(now),
    env.DB.prepare("INSERT INTO writer_sessions (token_hash, writer_id, created_at, expires_at) VALUES (?1, ?2, ?3, ?4)").bind(await sha256(token), writerId, now, now + SESSION_MS),
  ]);
  return token;
}

export const signedIn = (token: string) => { const r = json({ ok: true }); r.headers.set("Set-Cookie", accountCookie(token, SESSION_MS / 1000)); return r; };

export async function setPassword(env: Env, writerId: number, password: string, now: number): Promise<void> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, ITERATIONS);
  await env.DB.prepare("INSERT INTO writer_passwords (writer_id, hash, salt, iterations, updated_at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (writer_id) DO UPDATE SET hash = excluded.hash, salt = excluded.salt, iterations = excluded.iterations, updated_at = excluded.updated_at")
    .bind(writerId, hex(hash), hex(salt), ITERATIONS, now).run();
}

export async function uniqueSlug(env: Env, name: string): Promise<string> {
  const base = slugify(name, "writer");
  for (let i = 0; i < 6; i++) {
    const s = i === 0 ? base : `${base}-${hex(crypto.getRandomValues(new Uint8Array(2)))}`;
    if (!(await env.DB.prepare("SELECT 1 FROM writers WHERE slug = ?1").bind(s).first())) return s;
  }
  return `${base}-${randomToken().slice(0, 10)}`;
}

/**
 * Someone proved they own this email (a provider said so, or an emailed link set their password). An account
 * made earlier with that address but never confirmed may belong to somebody else, so its password, sessions and
 * links are removed before the proven person takes it over; otherwise a pre-registered account could be used to enter later.
 */
async function adopt(env: Env, writerId: number, now: number): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM writer_passwords WHERE writer_id = ?1 AND (SELECT email_verified_at FROM writers WHERE id = ?1) IS NULL").bind(writerId),
    env.DB.prepare("DELETE FROM writer_sessions WHERE writer_id = ?1 AND (SELECT email_verified_at FROM writers WHERE id = ?1) IS NULL").bind(writerId),
    env.DB.prepare("DELETE FROM writer_links WHERE writer_id = ?1 AND (SELECT email_verified_at FROM writers WHERE id = ?1) IS NULL").bind(writerId),
    env.DB.prepare("UPDATE writers SET email_verified_at = COALESCE(email_verified_at, ?2) WHERE id = ?1").bind(writerId, now),
  ]);
}

type Found = { id: number; blocked_at: number | null; deleted_at: number | null };

/** The account for an email a person has proved (see adopt), made if none; null when that account is blocked or deleted. */
async function accountForProvedEmail(env: Env, email: string, name: string, now: number): Promise<number | null> {
  const w = await env.DB.prepare("SELECT id, blocked_at, deleted_at FROM writers WHERE email = ?1").bind(email).first<Found>();
  if (w) { if (w.blocked_at || w.deleted_at) return null; await adopt(env, w.id, now); return w.id; }
  const nm = cleanName(name) ?? cleanName(email.split("@")[0]) ?? FRIEND;
  const r = await env.DB.prepare("INSERT INTO writers (email, name, slug, email_verified_at, created_at) VALUES (?1, ?2, ?3, ?4, ?4) RETURNING id").bind(email, nm, await uniqueSlug(env, nm), now).first<{ id: number }>();
  return r!.id;
}

/**
 * The older /review/api/login and /admin/api/login (and their set-password links) now give the account cookie.
 * The person's password was already checked against the old table; the account gets it too when it has none
 * (or always, after a reset link).
 */
export async function accountFromOldLogin(env: Env, email: string, name: string, password: string, replace: boolean, now: number): Promise<Response | null> {
  const id = await accountForProvedEmail(env, email.trim().toLowerCase(), name, now);
  if (id === null) return null;
  if (replace || !(await env.DB.prepare("SELECT 1 FROM writer_passwords WHERE writer_id = ?1").bind(id).first())) await setPassword(env, id, password, now);
  if (replace) await env.DB.prepare("DELETE FROM writer_sessions WHERE writer_id = ?1").bind(id).run();
  return signedIn(await createSession(env, id, now));
}

/** Ends the account session and the old reviewer and admin sessions behind the cookies sent, and returns the cookies that clear them. */
export async function logoutCookies(req: Request, env: Env): Promise<string[]> {
  const out: string[] = [];
  for (const [name, table] of [[WRITER_COOKIE, "writer_sessions"], [COOKIE, "reviewer_sessions"], [ADMIN_COOKIE, "admin_sessions"]] as const) {
    const t = readCookieNamed(req, name);
    if (t && /^[0-9a-f]{64}$/.test(t)) await env.DB.prepare(`DELETE FROM ${table} WHERE token_hash = ?1`).bind(await sha256(t)).run();
    if (t) out.push(`${name}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`);
  }
  if (!out.some((c) => c.startsWith(WRITER_COOKIE))) out.push(`${WRITER_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`);
  return out;
}

// ---- names from providers
const FRIEND = "Paite Daily friend";
export function cleanName(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = [...v.normalize("NFC").replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim()].slice(0, 60).join("").trim();
  return t.length >= 2 ? t : null;
}

// ---- OAuth
const configured = (env: Env, p: Provider) => p === "google" ? !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) : !!(env.FACEBOOK_APP_ID && env.FACEBOOK_APP_SECRET);
export const whatsappOn = (env: Env) => !!(env.WHATSAPP_NUMBER && env.WHATSAPP_VERIFY_TOKEN && env.WHATSAPP_APP_SECRET);
export const providerStatus = (env: Env) => ({ google: configured(env, "google"), facebook: configured(env, "facebook"), whatsapp: whatsappOn(env) });

type Payload = { p: Provider; s: string; v: string; n: string; w: number | null; x: number };
export type Profile = { subject: string; email: string | null; name: string | null };

async function mac(env: Env, data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(env.SESSION_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(await crypto.subtle.sign("HMAC", key, enc.encode("oauth-cookie:" + data)));
}
const seal = async (env: Env, p: Payload) => { const d = b64url(enc.encode(JSON.stringify(p))); return `${d}.${await mac(env, d)}`; };
async function open(env: Env, raw: string | null): Promise<Payload | null> {
  const i = raw ? raw.indexOf(".") : -1;
  if (!raw || i < 1 || raw.length > 2000) return null;
  const d = raw.slice(0, i);
  if (!safeEq(raw.slice(i + 1), await mac(env, d))) return null;
  try {
    const p = JSON.parse(new TextDecoder().decode(unb64url(d))) as Payload;
    return p && typeof p.s === "string" && typeof p.v === "string" && typeof p.n === "string" && typeof p.x === "number" && PROVIDERS.includes(p.p) ? p : null;
  } catch { return null; }
}
const oauthCookie = (v: string, maxAge: number) => `${OAUTH_COOKIE}=${v}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
const go = (to: string, cookie: string) => new Response(null, { status: 302, headers: { Location: to, "Set-Cookie": cookie, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });

async function googleProfile(env: Env, f: typeof fetch, code: string, verifier: string, redirect: string, now: number): Promise<Profile | null> {
  const r = await f("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: env.GOOGLE_CLIENT_ID!, client_secret: env.GOOGLE_CLIENT_SECRET!, redirect_uri: redirect, grant_type: "authorization_code", code_verifier: verifier }).toString() });
  if (!r.ok) return null;
  const idt = ((await r.json()) as { id_token?: unknown }).id_token;
  const parts = typeof idt === "string" ? idt.split(".") : [];
  if (parts.length !== 3) return null;
  // The token came straight from Google over TLS in answer to our own request, so its signature is not checked; its claims are.
  const c = JSON.parse(new TextDecoder().decode(unb64url(parts[1]))) as Record<string, unknown>;
  if ((c.iss !== "https://accounts.google.com" && c.iss !== "accounts.google.com") || c.aud !== env.GOOGLE_CLIENT_ID || typeof c.exp !== "number" || c.exp * 1000 <= now) return null;
  if (typeof c.sub !== "string" || !c.sub || c.sub.length > 255) return null;
  const email = typeof c.email === "string" && (c.email_verified === true || c.email_verified === "true") ? c.email.trim().toLowerCase().slice(0, 120) : null;
  return { subject: c.sub, email: email && /^[^\s@<>,;"']+@[^\s@<>,;"']+\.[^\s@<>,;"']+$/.test(email) ? email : null, name: cleanName(c.name) };
}

async function facebookProfile(env: Env, f: typeof fetch, code: string, redirect: string): Promise<Profile | null> {
  const q = new URLSearchParams({ client_id: env.FACEBOOK_APP_ID!, client_secret: env.FACEBOOK_APP_SECRET!, redirect_uri: redirect, code });
  const t = await f(`https://graph.facebook.com/v19.0/oauth/access_token?${q}`);
  if (!t.ok) return null;
  const token = ((await t.json()) as { access_token?: unknown }).access_token;
  if (typeof token !== "string" || !token) return null;
  const me = await f(`https://graph.facebook.com/v19.0/me?${new URLSearchParams({ fields: "id,name", access_token: token })}`);
  if (!me.ok) return null;
  const m = (await me.json()) as { id?: unknown; name?: unknown };
  if (typeof m.id !== "string" || !m.id || m.id.length > 255) return null;
  // No email from Facebook: it can hand back an address it never confirmed, which must not open someone's
  // existing account or give a reviewer or admin role. Facebook joins an existing account only through "connect".
  return { subject: m.id, email: null, name: cleanName(m.name) };
}

/** Finds (identity, then proved email) or makes the account for a provider profile. "blocked" refuses; "taken" is a connect to someone else's identity. */
export async function accountForIdentity(env: Env, provider: string, who: Profile, now: number, connectTo: number | null): Promise<number | "blocked" | "taken"> {
  const known = await env.DB.prepare("SELECT i.writer_id, w.blocked_at, w.deleted_at FROM account_identities i JOIN writers w ON w.id = i.writer_id WHERE i.provider = ?1 AND i.subject = ?2").bind(provider, who.subject).first<{ writer_id: number; blocked_at: number | null; deleted_at: number | null }>();
  if (connectTo !== null) {
    if (known) return known.writer_id === connectTo ? connectTo : "taken";
    const me = await env.DB.prepare("SELECT blocked_at, deleted_at FROM writers WHERE id = ?1").bind(connectTo).first<{ blocked_at: number | null; deleted_at: number | null }>();
    if (!me || me.blocked_at || me.deleted_at) return "blocked";
    await env.DB.prepare("INSERT OR IGNORE INTO account_identities (provider, subject, writer_id, email, created_at) VALUES (?1, ?2, ?3, ?4, ?5)").bind(provider, who.subject, connectTo, who.email, now).run();
    const now2 = await env.DB.prepare("SELECT writer_id FROM account_identities WHERE provider = ?1 AND subject = ?2").bind(provider, who.subject).first<{ writer_id: number }>();
    return now2?.writer_id === connectTo ? connectTo : "taken";
  }
  if (known) return known.blocked_at || known.deleted_at ? "blocked" : known.writer_id;
  let id: number | null = null;
  if (who.email) {
    const w = await env.DB.prepare("SELECT id, blocked_at, deleted_at FROM writers WHERE email = ?1").bind(who.email).first<Found>();
    if (w) { if (w.blocked_at || w.deleted_at) return "blocked"; await adopt(env, w.id, now); id = w.id; }
  }
  if (id === null) {
    const name = who.name ?? FRIEND;
    const slug = await uniqueSlug(env, name);
    const res = await env.DB.batch([
      env.DB.prepare("INSERT INTO writers (email, name, slug, email_verified_at, created_at) VALUES (?1, ?2, ?3, ?4, ?5) RETURNING id").bind(who.email, name, slug, who.email ? now : null, now),
      env.DB.prepare("INSERT INTO account_identities (provider, subject, writer_id, email, created_at) SELECT ?1, ?2, id, ?3, ?4 FROM writers WHERE slug = ?5").bind(provider, who.subject, who.email, now, slug),
    ]);
    return (res[0].results[0] as { id: number }).id;
  }
  await env.DB.prepare("INSERT OR IGNORE INTO account_identities (provider, subject, writer_id, email, created_at) VALUES (?1, ?2, ?3, ?4, ?5)").bind(provider, who.subject, id, who.email, now).run();
  const owner = await env.DB.prepare("SELECT writer_id FROM account_identities WHERE provider = ?1 AND subject = ?2").bind(provider, who.subject).first<{ writer_id: number }>();
  return owner!.writer_id;
}

/** GET /auth/providers, /auth/<provider>/start and /auth/<provider>/callback. */
export async function handleAuth(req: Request, env: Env, deps: Deps): Promise<Response> {
  const url = new URL(req.url);
  if (req.method !== "GET") return json({ error: "not_found" }, 404);
  if (url.pathname === "/auth/providers") return json({ ...providerStatus(env), turnstileSiteKey: env.TURNSTILE_SITE_KEY });
  const m = /^\/auth\/(google|facebook)\/(start|callback)$/.exec(url.pathname);
  if (!m) return json({ error: "not_found" }, 404);
  const provider = m[1] as Provider, now = deps.now();
  const redirect = `${url.origin}/auth/${provider}/callback`;
  const back = (code: string, next = "/", clear = oauthCookie("", 0)) => go(`/signin?e=${code}&next=${encodeURIComponent(next)}`, clear);

  if (m[2] === "start") {
    const next = safeNext(url.searchParams.get("next"));
    if (!configured(env, provider)) return back("off", next);
    let writerId: number | null = null;
    if (url.searchParams.get("connect") === "1") {
      writerId = (await accountSession(req, env, now))?.writerId ?? null;
      if (writerId === null) return back("signin", next);
    }
    const state = randomToken(), verifier = randomToken();
    const cookie = oauthCookie(await seal(env, { p: provider, s: state, v: verifier, n: next, w: writerId, x: now + OAUTH_MS }), OAUTH_MS / 1000);
    const q = provider === "google"
      ? new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID!, redirect_uri: redirect, response_type: "code", scope: "openid email profile", state, code_challenge: b64url(await crypto.subtle.digest("SHA-256", enc.encode(verifier))), code_challenge_method: "S256" })
      : new URLSearchParams({ client_id: env.FACEBOOK_APP_ID!, redirect_uri: redirect, response_type: "code", scope: "public_profile", state });
    return go(provider === "google" ? `https://accounts.google.com/o/oauth2/v2/auth?${q}` : `https://www.facebook.com/v19.0/dialog/oauth?${q}`, cookie);
  }

  // callback
  const key = `oauth-ip:${await hashIp(req.headers.get("CF-Connecting-IP") ?? "unknown", env.SESSION_SECRET)}`;
  if (await limited(env, key, 20, 15 * MIN, now)) return back("rate");
  await note(env, [key], now);
  const c = await open(env, readCookieNamed(req, OAUTH_COOKIE));
  const state = url.searchParams.get("state") ?? "", code = url.searchParams.get("code") ?? "";
  if (!c || c.p !== provider || c.x <= now || !safeEq(state, c.s) || !code || code.length > 2000 || url.searchParams.get("error") || !configured(env, provider)) return back(provider);
  const next = safeNext(c.n);
  let who: Profile | null = null;
  try {
    const f = deps.fetch ?? fetch;
    who = provider === "google" ? await googleProfile(env, f, code, c.v, redirect, now) : await facebookProfile(env, f, code, redirect);
  } catch { who = null; }
  if (!who) return back(provider, next);
  const id = await accountForIdentity(env, provider, who, now, c.w);
  if (id === "blocked") return back("blocked", next);
  if (id === "taken") return back("taken", next);
  // A Strict cookie set on a redirect that began at the provider is not sent on the next hop, so the page that
  // reads it must be reached by a navigation from this site: a 200 page that moves on by itself.
  const to = esc(next);
  const res = new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="robots" content="noindex"><meta http-equiv="refresh" content="0;url=${to}"><title>Signing in</title><p>Signing you in. <a href="${to}">Continue</a></p></html>`,
    { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" } });
  if (c.w === null) res.headers.append("Set-Cookie", accountCookie(await createSession(env, id, now), SESSION_MS / 1000));
  res.headers.append("Set-Cookie", oauthCookie("", 0));
  return res;
}

// ---- connected providers and deleting the account
/** Provider names the account has, and whether it can sign in with an email and password. */
export async function connections(env: Env, writerId: number): Promise<{ identities: string[]; password: boolean }> {
  const { results } = await env.DB.prepare("SELECT provider FROM account_identities WHERE writer_id = ?1 ORDER BY provider").bind(writerId).all<{ provider: string }>();
  const pw = await env.DB.prepare("SELECT 1 FROM writer_passwords p JOIN writers w ON w.id = p.writer_id WHERE p.writer_id = ?1 AND w.email IS NOT NULL").bind(writerId).first();
  return { identities: results.map((r) => r.provider), password: !!pw };
}

/** Removes one connected provider, unless it is the last way to sign in. */
export async function removeIdentity(env: Env, writerId: number, provider: unknown): Promise<boolean> {
  const c = await connections(env, writerId);
  if (typeof provider !== "string" || !c.identities.includes(provider) || (c.identities.length < 2 && !c.password)) return false;
  await env.DB.prepare("DELETE FROM account_identities WHERE writer_id = ?1 AND provider = ?2").bind(writerId, provider).run();
  return true;
}

/**
 * Deletes the account's way in and its personal details (plan 043 section 7). The row stays, marked deleted, so
 * dataset credits keep their id; the name stays on what was already given under CC BY, as the consent said.
 */
export async function deleteAccount(env: Env, writerId: number, now: number): Promise<void> {
  const w = await env.DB.prepare("SELECT email FROM writers WHERE id = ?1").bind(writerId).first<{ email: string | null }>();
  const old = w?.email ? [env.DB.prepare("DELETE FROM reviewer_sessions WHERE email = ?1").bind(w.email), env.DB.prepare("DELETE FROM admin_sessions WHERE email = ?1").bind(w.email),
    env.DB.prepare("DELETE FROM reviewer_passwords WHERE email = ?1").bind(w.email), env.DB.prepare("DELETE FROM admin_passwords WHERE email = ?1").bind(w.email)] : [];
  await env.DB.batch([
    env.DB.prepare("DELETE FROM writer_sessions WHERE writer_id = ?1").bind(writerId),
    env.DB.prepare("DELETE FROM account_identities WHERE writer_id = ?1").bind(writerId),
    env.DB.prepare("DELETE FROM writer_passwords WHERE writer_id = ?1").bind(writerId),
    env.DB.prepare("DELETE FROM writer_phones WHERE writer_id = ?1").bind(writerId),
    env.DB.prepare("DELETE FROM writer_links WHERE writer_id = ?1").bind(writerId),
    ...old,
    env.DB.prepare("UPDATE writers SET email = NULL, email_verified_at = NULL, bio = NULL, avatar_key = NULL, deleted_at = ?2 WHERE id = ?1").bind(writerId, now),
  ]);
}
