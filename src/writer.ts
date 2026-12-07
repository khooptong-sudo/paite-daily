import { hashIp, mail } from "./apply";
import { recordConsent, TERMS, withdrawConsent } from "./consent";
import { ITERATIONS, MAX_PASSWORD, MIN_PASSWORD, SESSION_MS, hex, pbkdf2, randomToken, sameBytes, sha256, unhex } from "./login";
import { uploadImage } from "./images";
import { handleOralWriter } from "./oral";
import { handleSongsWriter } from "./songs";
import { readSession } from "./session";
import { cleanText } from "./text";
import { json, type Deps, type Env } from "./types";
import { handleWriterPieces, limited, note, slugify, type Writer } from "./writings";

/**
 * Writer accounts: email and password (PBKDF2 as reviewers, reusing login.ts), their own cookie and
 * tables, emailed one-time links for verifying the email and resetting the password.
 */
export const WRITER_COOKIE = "__Host-paite_writer";
const MIN = 60_000, HOUR = 60 * MIN, VERIFY_MS = 24 * HOUR, RESET_MS = HOUR;
const EMAIL = /^[^\s@<>,;"']+@[^\s@<>,;"']+\.[^\s@<>,;"']+$/;
const SITE = "https://paite.lamkalabs.com";

const AVATAR_MAX = 200 * 1024;
export const avatarUrl = (key: string) => "/" + key;

/** Clears a writer's picture and deletes the object. */
export async function removeAvatar(env: Env, writerId: number, reason = "Removed by the writer", now = Date.now()): Promise<boolean> {
  const r = await env.DB.prepare("SELECT avatar_key FROM writers WHERE id = ?1").bind(writerId).first<{ avatar_key: string | null }>();
  if (!r) return false;
  await env.DB.batch([env.DB.prepare("UPDATE writers SET avatar_key = NULL WHERE id = ?1").bind(writerId), ...(r.avatar_key ? [withdrawConsent(env, "avatar", r.avatar_key, reason, now)] : [])]);
  if (r.avatar_key) await env.WIKI_FILES.delete(r.avatar_key);
  return true;
}

function readCookie(req: Request): string | null {
  for (const part of (req.headers.get("Cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === WRITER_COOKIE) return part.slice(i + 1).trim();
  }
  return null;
}
const cookie = (token: string, maxAge: number) => `${WRITER_COOKIE}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
const signedIn = (token: string) => { const r = json({ ok: true }); r.headers.set("Set-Cookie", cookie(token, SESSION_MS / 1000)); return r; };

type Row = { id: number; email: string; name: string; slug: string; bio: string | null; honorific: string | null; email_verified_at: number | null; blocked_at: number | null; avatar_key: string | null };

/** The writer behind the cookie (blocked or not), or null (no cookie or expired session). */
export async function findWriter(req: Request, env: Env, now: number): Promise<(Writer & { blocked: boolean }) | null> {
  const token = readCookie(req);
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
  const w = await env.DB.prepare("SELECT w.id, w.email, w.name, w.slug, w.bio, w.honorific, w.email_verified_at, w.blocked_at, w.avatar_key FROM writer_sessions s JOIN writers w ON w.id = s.writer_id WHERE s.token_hash = ?1 AND s.expires_at > ?2")
    .bind(await sha256(token), now).first<Row>();
  return w ? { id: w.id, email: w.email, name: w.name, slug: w.slug, bio: w.bio, honorific: w.honorific, verified: w.email_verified_at !== null, avatarKey: w.avatar_key, blocked: !!w.blocked_at } : null;
}

/** The signed-in writer, or null (no cookie, expired session or blocked writer). */
export async function verifyWriter(req: Request, env: Env, now: number): Promise<Writer | null> {
  const { blocked, ...w } = (await findWriter(req, env, now)) ?? { blocked: true };
  return blocked ? null : (w as Writer);
}

async function createSession(env: Env, writerId: number, now: number): Promise<string> {
  const token = randomToken();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM writer_sessions WHERE expires_at <= ?1").bind(now),
    env.DB.prepare("INSERT INTO writer_sessions (token_hash, writer_id, created_at, expires_at) VALUES (?1, ?2, ?3, ?4)").bind(await sha256(token), writerId, now, now + SESSION_MS),
  ]);
  return token;
}

async function setPassword(env: Env, writerId: number, password: string, now: number): Promise<void> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, ITERATIONS);
  await env.DB.prepare("INSERT INTO writer_passwords (writer_id, hash, salt, iterations, updated_at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (writer_id) DO UPDATE SET hash = excluded.hash, salt = excluded.salt, iterations = excluded.iterations, updated_at = excluded.updated_at")
    .bind(writerId, hex(hash), hex(salt), ITERATIONS, now).run();
}

// An unknown email costs the same work as a wrong password, so timing does not say which emails have an account.
async function checkLogin(env: Env, email: string, password: string): Promise<number | "blocked" | null> {
  const row = await env.DB.prepare("SELECT w.id, w.blocked_at, p.hash, p.salt, p.iterations FROM writers w JOIN writer_passwords p ON p.writer_id = w.id WHERE w.email = ?1")
    .bind(email).first<{ id: number; blocked_at: number | null; hash: string; salt: string; iterations: number }>();
  const got = await pbkdf2(password, row ? unhex(row.salt) : new Uint8Array(16), row?.iterations ?? ITERATIONS);
  return row && sameBytes(got, unhex(row.hash)) ? (row.blocked_at ? "blocked" : row.id) : null;
}

async function createLink(env: Env, writerId: number, purpose: "verify" | "reset", now: number): Promise<string> {
  const token = randomToken();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM writer_links WHERE expires_at <= ?1").bind(now),
    env.DB.prepare("INSERT INTO writer_links (token_hash, writer_id, purpose, expires_at) VALUES (?1, ?2, ?3, ?4)").bind(await sha256(token), writerId, purpose, now + (purpose === "verify" ? VERIFY_MS : RESET_MS)),
  ]);
  return `${SITE}/write/#${purpose}=${token}`;
}

/** Marks a link used and says whose it was, in one statement, so a link cannot be spent twice. */
const spend = (env: Env, token: unknown, purpose: string, now: number) =>
  typeof token === "string" && /^[0-9a-f]{64}$/.test(token)
    ? sha256(token).then((h) => env.DB.prepare("UPDATE writer_links SET used_at = ?3 WHERE token_hash = ?1 AND purpose = ?2 AND used_at IS NULL AND expires_at > ?3 RETURNING writer_id").bind(h, purpose, now).first<{ writer_id: number }>())
    : Promise.resolve(null);

async function uniqueSlug(env: Env, name: string): Promise<string> {
  const base = slugify(name, "writer");
  for (let i = 0; i < 6; i++) {
    const s = i === 0 ? base : `${base}-${hex(crypto.getRandomValues(new Uint8Array(2)))}`;
    if (!(await env.DB.prepare("SELECT 1 FROM writers WHERE slug = ?1").bind(s).first())) return s;
  }
  return `${base}-${randomToken().slice(0, 10)}`;
}

export async function handleWriter(req: Request, env: Env, deps: Deps, ctx?: ExecutionContext): Promise<Response> {
  const { pathname, origin, searchParams } = new URL(req.url);
  const sub = pathname.slice("/write/api".length);
  const from = req.headers.get("Origin");
  if ((req.method === "POST" || req.method === "PUT") && from !== null && from !== origin) return json({ error: "cross_site" }, 403);
  let b: Record<string, unknown> = {};
  // The picture upload is raw bytes, read below; every other POST is JSON.
  if (req.method === "POST" && sub !== "/avatar" && sub !== "/img") { try { const j = await req.json(); if (j && typeof j === "object" && !Array.isArray(j)) b = j as Record<string, unknown>; } catch {} }
  const now = deps.now();
  const later = async (p: Promise<unknown>) => { if (ctx) ctx.waitUntil(p); else await p; };
  const rawIp = req.headers.get("CF-Connecting-IP");
  const email = typeof b.email === "string" ? b.email.trim().toLowerCase().slice(0, 120) : "";
  const ip = () => hashIp(rawIp ?? "unknown", env.SESSION_SECRET);

  if (sub === "/signup" && req.method === "POST") {
    const name = cleanText(b.name, 60);
    if (!EMAIL.test(email) || !name || name.length < 2 || typeof b.password !== "string" || typeof b.turnstileToken !== "string") return json({ error: "bad_request", message: "Please check what you wrote and try again." }, 400);
    if (b.password.length < MIN_PASSWORD || b.password.length > MAX_PASSWORD) return json({ error: "weak_password", min: MIN_PASSWORD, message: `Use a password of ${MIN_PASSWORD} to ${MAX_PASSWORD} characters.` }, 400);
    const key = `signup-ip:${await ip()}`;
    if (await limited(env, key, 5, HOUR, now)) return json({ error: "rate_limited", message: "Too many tries. Please wait a while and try again." }, 429);
    await note(env, [key], now);
    if (!(await deps.verifyTurnstile(b.turnstileToken, rawIp, env))) return json({ error: "turnstile_failed", message: "The human check failed. Please try again." }, 403);
    // Same answer whether or not the email has an account; the owner of the address is told by email.
    if (await env.DB.prepare("SELECT 1 FROM writers WHERE email = ?1").bind(email).first()) {
      await later(mail(env, email, "Paite Daily: you already have a writer account", `Someone (hopefully you) tried to create a Paite Daily writer account with this email address, but you already have one.\n\nSign in at ${SITE}/write/ . If you forgot your password, use "Forgot Password" on that page.\n\nIf this was not you, ignore this email.\n`));
      return json({ ok: true });
    }
    const w = await env.DB.prepare("INSERT INTO writers (email, name, slug, created_at) VALUES (?1, ?2, ?3, ?4) RETURNING id").bind(email, name, await uniqueSlug(env, name), now).first<{ id: number }>();
    await setPassword(env, w!.id, b.password, now);
    await later(createLink(env, w!.id, "verify", now).then((l) => mail(env, email, "Paite Daily: confirm your email", `Welcome to Paite Daily, ${name}.\n\nOpen this link to confirm your email address:\n\n${l}\n\nThe link works once, for 24 hours. If you did not create an account, ignore this email.\n`)));
    return signedIn(await createSession(env, w!.id, now));
  }

  if (sub === "/login" && req.method === "POST") {
    if (!email || typeof b.password !== "string" || !b.password) return json({ error: "bad_request", message: "Please check what you wrote and try again." }, 400);
    const keys = [`login:${email}`, `login-ip:${await ip()}`];
    if ((await limited(env, keys[0], 10, 15 * MIN, now)) || (await limited(env, keys[1], 30, 15 * MIN, now))) return json({ error: "rate_limited", message: "Too many tries. Please wait a while and try again." }, 429);
    const id = await checkLogin(env, email, b.password.slice(0, MAX_PASSWORD));
    if (id === "blocked") return json({ error: "blocked", message: "This account has been blocked." }, 403);
    if (id === null) { await note(env, keys, now); return json({ error: "bad_login", message: "The email or password is not right." }, 401); }
    return signedIn(await createSession(env, id, now));
  }

  if (sub === "/logout" && req.method === "POST") {
    const t = readCookie(req);
    if (t) await env.DB.prepare("DELETE FROM writer_sessions WHERE token_hash = ?1").bind(await sha256(t)).run();
    const r = json({ ok: true });
    r.headers.set("Set-Cookie", cookie("", 0));
    return r;
  }

  if (sub === "/link" && req.method === "POST") {
    if (!email || (b.purpose !== "reset" && b.purpose !== "verify")) return json({ error: "bad_request", message: "Please check what you wrote and try again." }, 400);
    const keys = [`wlink:${email}`, `wlink-ip:${await ip()}`];
    if ((await limited(env, keys[0], 3, 15 * MIN, now)) || (await limited(env, keys[1], 10, 15 * MIN, now))) return json({ error: "rate_limited", message: "Too many tries. Please wait a while and try again." }, 429);
    await note(env, keys, now);
    // Always the same answer, so the page cannot be used to find out who has an account.
    const w = await env.DB.prepare("SELECT id, email_verified_at, blocked_at FROM writers WHERE email = ?1").bind(email).first<{ id: number; email_verified_at: number | null; blocked_at: number | null }>();
    if (w && !w.blocked_at && (b.purpose === "reset" || w.email_verified_at === null)) {
      const purpose = b.purpose;
      await later(createLink(env, w.id, purpose, now).then((l) => purpose === "reset"
        ? mail(env, email, "Paite Daily: choose a new password", `Open this link to choose a new Paite Daily password:\n\n${l}\n\nThe link works once, for one hour. If you did not ask for it, ignore this email: your password stays as it is.\n`)
        : mail(env, email, "Paite Daily: confirm your email", `Open this link to confirm your email address:\n\n${l}\n\nThe link works once, for 24 hours.\n`)));
    }
    return json({ ok: true });
  }

  if (sub === "/password" && req.method === "POST") {
    if (typeof b.password !== "string" || b.password.length < MIN_PASSWORD || b.password.length > MAX_PASSWORD) return json({ error: "weak_password", min: MIN_PASSWORD, message: `Use a password of ${MIN_PASSWORD} to ${MAX_PASSWORD} characters.` }, 400);
    const l = await spend(env, b.token, "reset", now);
    if (!l) return json({ error: "bad_link", message: "This link has expired or was already used. Ask for a new one." }, 400);
    const w = await env.DB.prepare("SELECT blocked_at FROM writers WHERE id = ?1").bind(l.writer_id).first<{ blocked_at: number | null }>();
    if (!w || w.blocked_at) return json({ error: "bad_link", message: "This link has expired or was already used. Ask for a new one." }, 400);
    await setPassword(env, l.writer_id, b.password, now);
    // A new password signs out every other device and clears the failed-attempt count.
    const row = await env.DB.prepare("SELECT email FROM writers WHERE id = ?1").bind(l.writer_id).first<{ email: string }>();
    await env.DB.batch([
      env.DB.prepare("DELETE FROM writer_sessions WHERE writer_id = ?1").bind(l.writer_id),
      env.DB.prepare("DELETE FROM writer_links WHERE writer_id = ?1 AND purpose = 'reset'").bind(l.writer_id),
      env.DB.prepare("DELETE FROM writer_attempts WHERE key = ?1").bind(`login:${row!.email}`),
    ]);
    return signedIn(await createSession(env, l.writer_id, now));
  }

  if (sub === "/verify" && req.method === "POST") {
    const l = await spend(env, b.token, "verify", now);
    if (!l) return json({ error: "bad_link", message: "This link has expired or was already used. Ask for a new one." }, 400);
    await env.DB.prepare("UPDATE writers SET email_verified_at = COALESCE(email_verified_at, ?2) WHERE id = ?1").bind(l.writer_id, now).run();
    return json({ ok: true });
  }

  // Everything below needs a signed-in writer.
  const w = await verifyWriter(req, env, now);
  if (!w) return json({ error: "sign_in", message: "Please sign in." }, 401);
  if (sub === "/me" && req.method === "GET") return json({ writer: { id: w.id, name: w.name, slug: w.slug, email: w.email, bio: w.bio, honorific: w.honorific, verified: w.verified, avatar: w.avatarKey ? avatarUrl(w.avatarKey) : null } });
  if (sub === "/profile" && req.method === "POST") {
    const name = cleanText(b.name, 60);
    const blank = b.bio === undefined || b.bio === null || (typeof b.bio === "string" && !b.bio.trim());
    const bio = blank ? null : cleanText(b.bio, 300);
    if (!name || name.length < 2 || (!blank && !bio)) return json({ error: "bad_request", message: "Please check what you wrote and try again." }, 400);
    const hon = b.honorific === undefined || b.honorific === null || b.honorific === "" ? null : b.honorific;
    if (hon !== null && hon !== "Pu" && hon !== "Pi") return json({ error: "bad_request", message: "Title must be Pu, Pi or none." }, 400);
    await env.DB.prepare("UPDATE writers SET name = ?2, bio = ?3, honorific = ?4 WHERE id = ?1").bind(w.id, name, bio, hon).run();
    return json({ ok: true });
  }
  // Phones this account holds. The first one linked is the account's home phone.
  if (sub === "/phone") {
    const first = () => env.DB.prepare("SELECT phone_id FROM writer_phones WHERE writer_id = ?1 ORDER BY linked_at, phone_id LIMIT 1").bind(w.id).first<{ phone_id: string }>();
    if (req.method === "GET") return json({ phoneId: (await first())?.phone_id ?? null });
    if (req.method === "POST") {
      const held = await readSession(req.headers.get("X-Session"), now, env.SESSION_SECRET);
      if (typeof b.phoneId !== "string" || !held || held !== b.phoneId) return json({ error: "forbidden" }, 403);
      await env.DB.prepare("INSERT OR IGNORE INTO writer_phones (phone_id, writer_id, linked_at) VALUES (?1, ?2, ?3)").bind(held, w.id, now).run();
      return json({ ok: true, phoneId: (await first())?.phone_id ?? held });
    }
  }
  if (sub === "/img" && req.method === "POST") return await uploadImage(req, env, `w:${w.id}`, now);
  if (sub === "/avatar" && req.method === "POST") {
    if (req.headers.get("X-Consent") !== "photo") return json({ error: "consent_required", message: "Please tick the box to say the photo is yours to share." }, 400);
    if ((await limited(env, `avatar:${w.id}`, 10, HOUR, now))) return json({ error: "rate_limited", message: "Too many picture changes. Please try again later." }, 429);
    await note(env, [`avatar:${w.id}`], now);
    const declared = Number(req.headers.get("content-length"));
    if ((req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase() !== "image/webp") return json({ error: "bad_request", message: "The picture must be a WebP image." }, 400);
    if (declared > AVATAR_MAX) return json({ error: "too_large", message: "The picture is too big." }, 413);
    const bytes = new Uint8Array(await req.arrayBuffer());
    if (bytes.length > AVATAR_MAX) return json({ error: "too_large", message: "The picture is too big." }, 413);
    const tag = (i: number, s: string) => [...s].every((c, k) => bytes[i + k] === c.charCodeAt(0));
    if (bytes.length < 16 || !tag(0, "RIFF") || !tag(8, "WEBP")) return json({ error: "bad_request", message: "The picture must be a WebP image." }, 400);
    const key = `avatars/w${w.id}-${hex(crypto.getRandomValues(new Uint8Array(8)))}.webp`;
    await env.WIKI_FILES.put(key, bytes, { httpMetadata: { contentType: "image/webp" } });
    await env.DB.batch([
      env.DB.prepare("UPDATE writers SET avatar_key = ?2 WHERE id = ?1").bind(w.id, key),
      recordConsent(env, { kind: "avatar", itemId: key, who: "writer:" + w.id, whoName: w.name, licence: "permission:show-on-page", terms: TERMS.avatar, method: "checkbox", at: now }),
      ...(w.avatarKey ? [withdrawConsent(env, "avatar", w.avatarKey, "Replaced by a new photo", now)] : []),
    ]);
    if (w.avatarKey) await env.WIKI_FILES.delete(w.avatarKey);
    return json({ ok: true, avatar: avatarUrl(key) });
  }
  if (sub === "/avatar/delete" && req.method === "POST") {
    await removeAvatar(env, w.id, "Removed by the writer", now);
    return json({ ok: true });
  }
  const oral = await handleOralWriter(req, env, w, sub, b, now);
  if (oral) return oral;
  const songs = await handleSongsWriter(env, w, req.method, sub, b, now);
  if (songs) return songs;
  const r = await handleWriterPieces(env, deps, w, req.method, sub, searchParams, b);
  return r ?? json({ error: "not_found" }, 404);
}
