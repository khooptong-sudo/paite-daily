import { env } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { addSentences, call, fakeDeps, makeAccount, NOW, PHONE_A, session } from "./helpers";
import { verifyAdmin } from "../src/admin";
import { safeNext } from "../src/accounts";
import { COOKIE, sha256, verifyReviewer } from "../src/login";
import backfill from "../migrations/0066_account_backfill.sql?raw";

const saved = { id: env.GOOGLE_CLIENT_ID, sec: env.GOOGLE_CLIENT_SECRET, fid: env.FACEBOOK_APP_ID, fsec: env.FACEBOOK_APP_SECRET, rev: env.REVIEWERS };
afterEach(() => { env.GOOGLE_CLIENT_ID = saved.id; env.GOOGLE_CLIENT_SECRET = saved.sec; env.FACEBOOK_APP_ID = saved.fid; env.FACEBOOK_APP_SECRET = saved.fsec; env.REVIEWERS = saved.rev; });
const configure = () => { env.GOOGLE_CLIENT_ID = "gid"; env.GOOGLE_CLIENT_SECRET = "gsecret"; env.FACEBOOK_APP_ID = "fid"; env.FACEBOOK_APP_SECRET = "fsecret"; };
const req = (cookie: string, path = "/") => new Request("https://paite.lamkalabs.com" + path, { headers: { Cookie: cookie } });
const DAY = 86_400_000;

describe("one account: roles", () => {
  it("an account with a confirmed reviewer email is a reviewer; the others are not", async () => {
    const ok = await makeAccount({ email: "rev@example.org" });
    expect(await verifyReviewer(req(ok.cookie), env, NOW)).toBe("rev@example.org");
    expect(await verifyReviewer(req((await makeAccount({ email: null })).cookie), env, NOW)).toBeNull();
    expect(await verifyReviewer(req((await makeAccount({ email: "stranger@example.org" })).cookie), env, NOW)).toBeNull();
    // the review API itself honours it, through the real check
    const r = await call("/review/api/me", { headers: { Cookie: ok.cookie } }, fakeDeps({ verifyReviewer: (rq, e) => verifyReviewer(rq, e, NOW) }));
    expect(r.status).toBe(200);
    // an email nobody has confirmed is not enough
    await env.DB.prepare("UPDATE writers SET email_verified_at = NULL WHERE id = ?1").bind(ok.id).run();
    expect(await verifyReviewer(req(ok.cookie), env, NOW)).toBeNull();
  });

  it("a removed reviewer fails, and a blocked or deleted account fails", async () => {
    env.REVIEWERS = "{}";
    await env.DB.prepare("INSERT INTO reviewers (email, name, added_by, removed_at) VALUES ('gone@example.org', 'Gone', 'o', datetime('now'))").run();
    expect(await verifyReviewer(req((await makeAccount({ email: "gone@example.org" })).cookie), env, NOW)).toBeNull();
    const b = await makeAccount({ email: "rev@example.org" });
    env.REVIEWERS = JSON.stringify({ "rev@example.org": "Rev" });
    expect(await verifyReviewer(req(b.cookie), env, NOW)).toBe("rev@example.org");
    await env.DB.prepare("UPDATE writers SET blocked_at = 1 WHERE id = ?1").bind(b.id).run();
    expect(await verifyReviewer(req(b.cookie), env, NOW)).toBeNull();
    await env.DB.prepare("UPDATE writers SET blocked_at = NULL, deleted_at = 1 WHERE id = ?1").bind(b.id).run();
    expect(await verifyReviewer(req(b.cookie), env, NOW)).toBeNull();
  });

  it("admin through the account needs a session under 7 days old; the old cookies keep working", async () => {
    const fresh = await makeAccount({ email: "owner@example.org", createdAt: NOW - 6 * DAY });
    const stale = await makeAccount({ writerId: fresh.id, createdAt: NOW - 8 * DAY });
    expect(await verifyAdmin(req(fresh.cookie), env, NOW)).toBe("owner@example.org");
    expect(await verifyAdmin(req(stale.cookie), env, NOW)).toBeNull();
    // a reviewer account is not an admin
    expect(await verifyAdmin(req((await makeAccount({ email: "rev@example.org" })).cookie), env, NOW)).toBeNull();
    // old admin and reviewer cookies
    const t = "ab".repeat(32);
    await env.DB.prepare("INSERT INTO admin_sessions (token_hash, email, created_at, expires_at) VALUES (?1, 'owner@example.org', ?2, ?3)").bind(await sha256(t), NOW, NOW + DAY).run();
    expect(await verifyAdmin(req(`__Host-paite_admin=${t}`), env, NOW)).toBe("owner@example.org");
    expect(await verifyAdmin(req(`__Host-paite_admin=${t}`), env, NOW + 2 * DAY)).toBeNull();
    const r = "cd".repeat(32);
    await env.DB.prepare("INSERT INTO reviewer_sessions (token_hash, email, created_at, expires_at) VALUES (?1, 'rev@example.org', ?2, ?3)").bind(await sha256(r), NOW, NOW + DAY).run();
    expect(await verifyReviewer(req(`${COOKIE}=${r}`), env, NOW)).toBe("rev@example.org");
    expect(await verifyReviewer(req(`${COOKIE}=${r}`), env, NOW + 2 * DAY)).toBeNull();
    await env.DB.prepare("DELETE FROM admin_sessions").run();
  });

  it("logout anywhere ends the account session and clears the old cookies too", async () => {
    const a = await makeAccount({ email: "rev@example.org" });
    const r = await call("/review/api/logout", { method: "POST", headers: { Cookie: `${a.cookie}; ${COOKIE}=${"ee".repeat(32)}` } });
    const set = r.headers.getSetCookie().join("\n");
    expect(set).toContain("__Host-paite_writer=; ");
    expect(set).toContain("__Host-paite_review=; ");
    expect((await env.DB.prepare("SELECT count(*) AS n FROM writer_sessions").first<{ n: number }>())!.n).toBe(0);
  });
});

describe("migration 0066: reviewers and admins get accounts", () => {
  const run = async () => { for (const s of backfill.split(/;\s*\n/).filter((x) => x.trim())) await env.DB.prepare(s).run(); };
  it("creates missing accounts, copies the password, leaves existing writers alone, and is safe to run twice", async () => {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO reviewers (email, name, added_by) VALUES ('Rev@Example.org', 'Rev One', 'o'), ('short@example.org', 'X', 'o'), ('gone@example.org', 'Gone', 'o')"),
      env.DB.prepare("UPDATE reviewers SET removed_at = 'x' WHERE email = 'gone@example.org'"),
      env.DB.prepare("INSERT INTO reviewer_passwords VALUES ('rev@example.org', 'h-rev', 's-rev', 100000, 5), ('short@example.org', 'h-short', 's-short', 100000, 5)"),
      env.DB.prepare("INSERT INTO admins VALUES ('adm@example.org', 'o', 1)"),
      env.DB.prepare("INSERT INTO admin_passwords VALUES ('adm@example.org', 'h-adm', 's-adm', 100000, 6), ('rev@example.org', 'h-adm2', 's-adm2', 100000, 6)"),
      // an existing, unconfirmed writer with a password of their own, for an admin email
      env.DB.prepare("INSERT INTO writers (id, email, name, slug, created_at) VALUES (77, 'owner@example.org', 'Early Bird', 'early', 1)"),
      env.DB.prepare("INSERT INTO writer_passwords VALUES (77, 'mine', 'mine-salt', 100000, 1)"),
      env.DB.prepare("INSERT INTO admins VALUES ('owner@example.org', 'o', 1)"),
      env.DB.prepare("INSERT INTO admin_passwords VALUES ('owner@example.org', 'h-owner', 's-owner', 100000, 6)"),
    ]);
    await run(); await run();
    const w = Object.fromEntries((await env.DB.prepare("SELECT email, name, email_verified_at AS v, slug FROM writers").all<{ email: string; name: string; v: number | null; slug: string }>()).results.map((r) => [r.email, r]));
    expect(w["rev@example.org"]).toMatchObject({ name: "Rev One" });
    expect(w["rev@example.org"].v).toBeGreaterThan(0);
    expect(w["short@example.org"].name).toBe("short"); // a one-letter name falls back to the part before the @
    expect(w["adm@example.org"].name).toBe("adm");
    expect(w["gone@example.org"]).toBeUndefined();
    expect(new Set(Object.values(w).map((r) => r.slug)).size).toBe(Object.keys(w).length);
    // existing writer untouched: still unconfirmed, still its own password
    expect(w["owner@example.org"]).toMatchObject({ name: "Early Bird", v: null });
    const pw = Object.fromEntries((await env.DB.prepare("SELECT w.email, p.hash, p.salt, p.iterations FROM writer_passwords p JOIN writers w ON w.id = p.writer_id").all<{ email: string; hash: string; salt: string; iterations: number }>()).results.map((r) => [r.email, r]));
    expect(pw["rev@example.org"]).toMatchObject({ hash: "h-rev", salt: "s-rev", iterations: 100000 }); // the reviewer password wins over the admin one
    expect(pw["adm@example.org"]).toMatchObject({ hash: "h-adm" });
    expect(pw["owner@example.org"].hash).toBe("mine");
    expect(Object.keys(w).length).toBe(4);
  });

  it("the writers table takes accounts with no email, and still refuses a repeated email", async () => {
    const cols = (await env.DB.prepare("PRAGMA table_info(writers)").all<{ name: string; notnull: number }>()).results;
    expect(cols.find((c) => c.name === "email")!.notnull).toBe(0);
    expect(cols.map((c) => c.name)).toEqual(expect.arrayContaining(["avatar_key", "honorific", "deleted_at"]));
    await env.DB.prepare("INSERT INTO writers (email, name, slug, created_at) VALUES (NULL, 'No Mail', 'nm1', 1), (NULL, 'No Mail', 'nm2', 1), ('a@x.org', 'Aa', 'a1', 1)").run();
    await expect(env.DB.prepare("INSERT INTO writers (email, name, slug, created_at) VALUES ('a@x.org', 'Bb', 'b1', 1)").run()).rejects.toThrow();
  });
});

describe("the next path rule", () => {
  it("keeps same-site paths and sends everything else to /", () => {
    for (const ok of ["/", "/dictionary/tui", "/write/?x=1#y", "/la/translate/abc"]) expect(safeNext(ok), ok).toBe(ok);
    for (const bad of ["//x", "//evil.com/a", "/\\x", "https://x", "http://evil.com", "javascript:alert(1)", "evil", "", "/\t/evil.com", "/a\\b", "/a\nb", null, 5, "/" + "a".repeat(400)]) expect(safeNext(bad), String(bad)).toBe("/");
  });
});

// ---- Google and Facebook, with the provider calls mocked
const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const claims = (o: Record<string, unknown> = {}) => ({ iss: "https://accounts.google.com", aud: "gid", sub: "g-123", exp: NOW / 1000 + 3600, email: "ann@example.org", email_verified: true, name: "Ann Lal", ...o });
const googleFetch = (c: Record<string, unknown> | null, seen: { url: string; body: string }[] = []) => (async (url: string, init?: RequestInit) => {
  seen.push({ url: String(url), body: String(init?.body ?? "") });
  return c ? new Response(JSON.stringify({ id_token: `x.${b64(c)}.y` })) : new Response("no", { status: 400 });
}) as unknown as typeof fetch;
const facebookFetch = (me: Record<string, unknown> | null, seen: string[] = []) => (async (url: string) => {
  seen.push(String(url));
  if (String(url).includes("/oauth/access_token")) return me ? new Response(JSON.stringify({ access_token: "fb-token" })) : new Response("no", { status: 400 });
  return new Response(JSON.stringify(me));
}) as unknown as typeof fetch;

const start = async (p: string, query = "", cookie?: string) => {
  const r = await call(`/auth/${p}/start${query}`, { headers: cookie ? { Cookie: cookie } : {} });
  const loc = r.headers.get("Location") ?? "";
  return { r, loc, url: loc.startsWith("http") ? new URL(loc) : null, cookie: (r.headers.get("Set-Cookie") ?? "").split(";")[0] };
};
const callback = (p: string, state: string, cookie: string, f: typeof fetch, extra = "", ip = "9.9.9.9") =>
  call(`/auth/${p}/callback?code=abc&state=${state}${extra}`, { headers: { Cookie: cookie, "CF-Connecting-IP": ip } }, fakeDeps({ fetch: f }));
const writerCookie = (r: Response) => r.headers.getSetCookie().find((c) => c.startsWith("__Host-paite_writer=") && !c.includes("Max-Age=0"));
const rows = async (sql: string) => (await env.DB.prepare(sql).all<Record<string, any>>()).results;

describe("which providers are on", () => {
  it("/auth/providers reflects the secrets, and whatsapp is false for now", async () => {
    env.GOOGLE_CLIENT_ID = undefined; env.GOOGLE_CLIENT_SECRET = undefined; env.FACEBOOK_APP_ID = undefined; env.FACEBOOK_APP_SECRET = undefined;
    expect(await (await call("/auth/providers")).json()).toMatchObject({ google: false, facebook: false, whatsapp: false });
    env.GOOGLE_CLIENT_ID = "gid"; // one of the two is not enough
    expect(await (await call("/auth/providers")).json()).toMatchObject({ google: false });
    configure();
    expect(await (await call("/auth/providers")).json()).toMatchObject({ google: true, facebook: true, whatsapp: false });
  });
  it("an unconfigured provider does not start", async () => {
    env.GOOGLE_CLIENT_ID = undefined;
    const s = await start("google", "?next=/x");
    expect(s.r.status).toBe(302);
    expect(s.loc).toMatch(/^\/signin\?e=off/);
  });
});

describe("Google sign-in", () => {
  it("start sends the person to Google with state and PKCE, and keeps them in a short-lived cookie", async () => {
    configure();
    const s = await start("google", "?next=/dictionary/tui");
    expect(s.url!.origin + s.url!.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(s.url!.searchParams.get("redirect_uri")).toBe("https://paite.lamkalabs.com/auth/google/callback");
    expect(s.url!.searchParams.get("scope")).toBe("openid email profile");
    expect(s.url!.searchParams.get("state")).toMatch(/^[0-9a-f]{64}$/);
    expect(s.url!.searchParams.get("code_challenge_method")).toBe("S256");
    const set = s.r.headers.get("Set-Cookie")!;
    expect(set).toMatch(/^__Host-paite_oauth=[^;]+; Path=\/; Max-Age=600; HttpOnly; Secure; SameSite=Lax$/);
    expect(s.loc).not.toContain("gsecret");
  });

  it("a new person: the code is exchanged server-side with the verifier and secret, the account is made and signed in", async () => {
    configure();
    const s = await start("google", "?next=/dictionary/tui"), seen: { url: string; body: string }[] = [];
    const r = await callback("google", s.url!.searchParams.get("state")!, s.cookie, googleFetch(claims(), seen));
    expect(r.status).toBe(200);
    expect(await r.text()).toContain('content="0;url=/dictionary/tui"');
    const set = writerCookie(r)!;
    expect(set).toMatch(/^__Host-paite_writer=[0-9a-f]{64}; Path=\/; Max-Age=2592000; HttpOnly; Secure; SameSite=Strict$/);
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toBe("https://oauth2.googleapis.com/token");
    const form = new URLSearchParams(seen[0].body);
    expect(form.get("code_verifier")).toMatch(/^[0-9a-f]{64}$/);
    expect(form.get("client_secret")).toBe("gsecret");
    expect(form.get("redirect_uri")).toBe("https://paite.lamkalabs.com/auth/google/callback");
    const w = await rows("SELECT id, email, name, email_verified_at AS v FROM writers");
    expect(w).toMatchObject([{ email: "ann@example.org", name: "Ann Lal", v: NOW }]);
    expect(await rows("SELECT provider, subject, writer_id FROM account_identities")).toMatchObject([{ provider: "google", subject: "g-123", writer_id: w[0].id }]);
    // the cookie works, and only its hash is stored
    const token = set.split(";")[0].split("=")[1];
    expect((await call("/write/api/me", { headers: { Cookie: `__Host-paite_writer=${token}` } })).status).toBe(200);
    expect((await rows("SELECT token_hash FROM writer_sessions"))[0].token_hash).toBe(await sha256(token));
    // the oauth cookie is cleared
    expect(r.headers.getSetCookie().some((c) => c.startsWith("__Host-paite_oauth=;") && c.includes("Max-Age=0"))).toBe(true);
  });

  it("the same Google person signs in to the same account", async () => {
    configure();
    for (let i = 0; i < 2; i++) {
      const s = await start("google");
      expect((await callback("google", s.url!.searchParams.get("state")!, s.cookie, googleFetch(claims({ email: "changed@example.org" })), "", "8.8.8." + i)).status).toBe(200);
    }
    expect(await rows("SELECT id FROM writers")).toHaveLength(1);
    expect(await rows("SELECT subject FROM account_identities")).toHaveLength(1);
  });

  it("a verified email that already has an account joins that account; an unconfirmed one loses its old password and sessions", async () => {
    configure();
    const mine = await makeAccount({ email: "ann@example.org", name: "Ann Before" });
    const s = await start("google");
    expect((await callback("google", s.url!.searchParams.get("state")!, s.cookie, googleFetch(claims()))).status).toBe(200);
    expect(await rows("SELECT id, name FROM writers")).toMatchObject([{ id: mine.id, name: "Ann Before" }]);
    expect(await rows("SELECT writer_id FROM account_identities")).toMatchObject([{ writer_id: mine.id }]);
    expect(await rows("SELECT 1 FROM writer_sessions WHERE token_hash = '" + (await sha256(mine.token)) + "'")).toHaveLength(1); // a confirmed account keeps its sessions

    await env.DB.prepare("DELETE FROM account_identities").run();
    await env.DB.prepare("UPDATE writers SET email_verified_at = NULL WHERE id = ?1").bind(mine.id).run();
    await env.DB.prepare("INSERT INTO writer_passwords VALUES (?1, 'h', 's', 100000, 1)").bind(mine.id).run();
    const s2 = await start("google");
    expect((await callback("google", s2.url!.searchParams.get("state")!, s2.cookie, googleFetch(claims()), "", "7.7.7.7")).status).toBe(200);
    expect(await rows("SELECT * FROM writer_passwords")).toHaveLength(0);
    expect((await rows("SELECT email_verified_at AS v FROM writers WHERE id = " + mine.id))[0].v).toBe(NOW);
    // the old (possibly someone else's) session is gone; only the new sign-in's remains
    expect(await rows("SELECT 1 FROM writer_sessions WHERE token_hash = '" + (await sha256(mine.token)) + "'")).toHaveLength(0);
    expect(await rows("SELECT writer_id FROM writer_sessions")).toMatchObject([{ writer_id: mine.id }]);
  });

  it("refuses a wrong state, a missing or forged cookie, and never calls Google", async () => {
    configure();
    const s = await start("google"), seen: { url: string; body: string }[] = [];
    const f = googleFetch(claims(), seen);
    const state = s.url!.searchParams.get("state")!;
    for (const [st, ck] of [["0".repeat(64), s.cookie], [state, ""], [state, s.cookie.slice(0, -2) + "xx"], [state, s.cookie.replace(/^([^=]+=)[^.]+/, "$1" + "e30")]] as const) {
      const r = await callback("google", st, ck, f);
      expect(r.status).toBe(302);
      expect(r.headers.get("Location")).toMatch(/^\/signin\?e=google/);
      expect(writerCookie(r)).toBeUndefined();
    }
    expect(seen).toHaveLength(0);
    expect(await rows("SELECT id FROM writers")).toHaveLength(0);
  });

  it("refuses a cookie from the other provider and a code Google rejects", async () => {
    configure();
    const g = await start("google"), fb = await start("facebook");
    expect((await callback("facebook", fb.url!.searchParams.get("state")!, g.cookie, facebookFetch({ id: "1" }))).headers.get("Location")).toMatch(/e=facebook/);
    expect((await callback("google", g.url!.searchParams.get("state")!, g.cookie, googleFetch(null))).headers.get("Location")).toMatch(/e=google/);
  });

  it("checks the id token: audience, issuer, expiry; an unverified email is not used", async () => {
    configure();
    const bad = [{ aud: "someone-else" }, { iss: "https://evil.example" }, { exp: NOW / 1000 - 1 }, { sub: "" }];
    for (const [i, o] of bad.entries()) {
      const s = await start("google");
      const r = await callback("google", s.url!.searchParams.get("state")!, s.cookie, googleFetch(claims(o)), "", "6.6.6." + i);
      expect(r.status, JSON.stringify(o)).toBe(302);
      expect(writerCookie(r)).toBeUndefined();
    }
    expect(await rows("SELECT id FROM writers")).toHaveLength(0);
    // email_verified false: signs in, but the email is neither stored nor used to find an account
    const other = await makeAccount({ email: "ann@example.org", name: "Someone Else" });
    const s = await start("google");
    expect((await callback("google", s.url!.searchParams.get("state")!, s.cookie, googleFetch(claims({ email_verified: false })), "", "5.5.5.5")).status).toBe(200);
    const w = await rows("SELECT id, email, name FROM writers ORDER BY id");
    expect(w).toHaveLength(2);
    expect(w[1]).toMatchObject({ email: null, name: "Ann Lal" });
    expect(w[0].id).toBe(other.id);
  });

  it("a blocked account is refused", async () => {
    configure();
    const mine = await makeAccount({ email: "ann@example.org" });
    await env.DB.prepare("INSERT INTO account_identities VALUES ('google', 'g-123', ?1, 'ann@example.org', 1)").bind(mine.id).run();
    await env.DB.prepare("UPDATE writers SET blocked_at = 1 WHERE id = ?1").bind(mine.id).run();
    const s = await start("google");
    const r = await callback("google", s.url!.searchParams.get("state")!, s.cookie, googleFetch(claims()));
    expect(r.headers.get("Location")).toMatch(/e=blocked/);
    expect(writerCookie(r)).toBeUndefined();
  });

  it("returns to ?next= only for same-site paths", async () => {
    configure();
    for (const [i, [given, back]] of [["//evil.com", "/"], ["/\\evil.com", "/"], ["https://evil.com/x", "/"], ["/write/", "/write/"]].entries()) {
      const s = await start("google", "?next=" + encodeURIComponent(given));
      const r = await callback("google", s.url!.searchParams.get("state")!, s.cookie, googleFetch(claims({ sub: "g-n" + i })), "", "4.4.4." + i);
      expect(await r.text(), given).toContain(`content="0;url=${back}"`);
    }
  });

  it("limits callbacks per address", async () => {
    configure();
    let last = "";
    for (let i = 0; i < 22; i++) last = (await callback("google", "0".repeat(64), "", googleFetch(null), "", "3.3.3.3")).headers.get("Location") ?? "";
    expect(last).toMatch(/e=rate/);
  });
});

describe("Facebook sign-in", () => {
  it("makes an account without an email (Facebook email is never used)", async () => {
    configure();
    const s = await start("facebook");
    expect(s.url!.origin + s.url!.pathname).toBe("https://www.facebook.com/v19.0/dialog/oauth");
    expect(s.url!.searchParams.get("scope")).toBe("public_profile");
    const seen: string[] = [];
    const r = await callback("facebook", s.url!.searchParams.get("state")!, s.cookie, facebookFetch({ id: "f-1", name: "Bela Thang" }, seen));
    expect(r.status).toBe(200);
    expect(seen[0]).toContain("https://graph.facebook.com/v19.0/oauth/access_token?");
    expect(seen[1]).toContain("/me?fields=id%2Cname&");
    expect(await rows("SELECT email, name, email_verified_at AS v FROM writers")).toMatchObject([{ email: null, name: "Bela Thang", v: null }]);
    // the same Facebook person again: same account
    const s2 = await start("facebook");
    await callback("facebook", s2.url!.searchParams.get("state")!, s2.cookie, facebookFetch({ id: "f-1", name: "Other Name" }), "", "2.2.2.2");
    expect(await rows("SELECT id FROM writers")).toHaveLength(1);
    // an account with no email is never a reviewer or admin
    const w = (await rows("SELECT id FROM writers"))[0].id;
    const tok = "f1".repeat(32);
    await env.DB.prepare("INSERT INTO writer_sessions VALUES (?1, ?2, ?3, ?4)").bind(await sha256(tok), w, NOW, NOW + DAY).run();
    expect(await verifyReviewer(req(`__Host-paite_writer=${tok}`), env, NOW)).toBeNull();
    expect(await verifyAdmin(req(`__Host-paite_writer=${tok}`), env, NOW)).toBeNull();
  });

  it("a short or missing name becomes 'Paite Daily friend'", async () => {
    configure();
    const s = await start("facebook");
    await callback("facebook", s.url!.searchParams.get("state")!, s.cookie, facebookFetch({ id: "f-2", name: "A", email: "bela@example.org" }));
    expect(await rows("SELECT email, name, email_verified_at AS v FROM writers")).toMatchObject([{ email: null, name: "Paite Daily friend", v: null }]);
  });

  it("an email Facebook sends back never opens an existing account", async () => {
    configure();
    const rev = await makeAccount({ email: "reviewer@example.org" });
    const s = await start("facebook");
    await callback("facebook", s.url!.searchParams.get("state")!, s.cookie, facebookFetch({ id: "f-3", name: "Someone", email: "reviewer@example.org" }));
    const ids = await rows("SELECT writer_id FROM account_identities WHERE provider = 'facebook'");
    expect(ids).toHaveLength(1);
    expect(ids[0].writer_id).not.toBe(rev.id);
  });
});

describe("connecting and disconnecting", () => {
  it("a signed-in person connects a provider to their account, and another account's identity is refused", async () => {
    configure();
    const me = await makeAccount({ email: "me@example.org" }), other = await makeAccount({ email: "other@example.org" });
    await env.DB.prepare("INSERT INTO account_identities VALUES ('google', 'g-taken', ?1, NULL, 1)").bind(other.id).run();
    expect((await start("google", "?connect=1&next=/write/")).loc).toMatch(/^\/signin\?e=signin/); // not signed in: refused
    const s = await start("google", "?connect=1&next=/write/", me.cookie);
    const r = await callback("google", s.url!.searchParams.get("state")!, s.cookie, googleFetch(claims({ sub: "g-new", email: "elsewhere@example.org" })));
    expect(r.status).toBe(200);
    expect(writerCookie(r)).toBeUndefined(); // no new session: the person is still signed in as themself
    expect(await rows("SELECT writer_id FROM account_identities WHERE subject = 'g-new'")).toMatchObject([{ writer_id: me.id }]);
    expect(await rows("SELECT id FROM writers")).toHaveLength(2);
    const s2 = await start("google", "?connect=1", me.cookie);
    const r2 = await callback("google", s2.url!.searchParams.get("state")!, s2.cookie, googleFetch(claims({ sub: "g-taken" })), "", "1.1.1.1");
    expect(r2.status).toBe(302);
    expect(r2.headers.get("Location")).toMatch(/e=taken/);
    expect(await rows("SELECT writer_id FROM account_identities WHERE subject = 'g-taken'")).toMatchObject([{ writer_id: other.id }]);
  });

  it("the last way to sign in cannot be removed", async () => {
    const solo = await makeAccount({ email: null });
    await env.DB.prepare("INSERT INTO account_identities VALUES ('facebook', 'f-9', ?1, NULL, 1)").bind(solo.id).run();
    const rm = (c: string, provider: string) => call("/write/api/identity/remove", { method: "POST", headers: { Cookie: c }, body: JSON.stringify({ provider }) });
    expect((await rm(solo.cookie, "facebook")).status).toBe(400);
    expect(await rows("SELECT provider FROM account_identities")).toHaveLength(1);
    // with a password and an email it can go
    const both = await makeAccount({ email: "both@example.org" });
    await env.DB.prepare("INSERT INTO account_identities VALUES ('google', 'g-9', ?1, NULL, 1)").bind(both.id).run();
    await env.DB.prepare("INSERT INTO writer_passwords VALUES (?1, 'h', 's', 100000, 1)").bind(both.id).run();
    const me = await (await call("/write/api/me", { headers: { Cookie: both.cookie } })).json<{ writer: { identities: string[]; password: boolean } }>();
    expect(me.writer).toMatchObject({ identities: ["google"], password: true });
    expect((await rm(both.cookie, "google")).status).toBe(200);
    expect(await rows("SELECT provider FROM account_identities WHERE writer_id = " + both.id)).toHaveLength(0);
  });
});

describe("sign in to contribute", () => {
  const send: [string, unknown][] = [
    ["/api/answer", { sentenceId: 1, paite: "Ka dam" }], ["/api/word", { paite: "Tui", english: "Water" }], ["/api/word/meaning", { id: 1, english: "x" }],
    ["/api/link", { id: 1, same: "x" }], ["/api/link/pair", { paite: "a", other: "b", kind: "same" }], ["/api/proverb/answer", { id: 1, paite: "x" }],
    ["/api/proverb/submit", { paite: "a", english: "b" }], ["/api/record?reviewId=1", {}], ["/api/word-recordings?slug=tui&word=Tui", {}],
    ["/api/dictionary/fix", { entry: "en|water", suggestion: "Tui" }], ["/api/song/suggest", { song: "x", lines: [{ n: 1, english: "y" }] }],
    ["/api/converse/correct", { replyId: 1, partIndex: 0, paite: "x" }],
  ];
  it("every send answers 401 sign_in without an account, even with a phone session", async () => {
    const s = await session(PHONE_A);
    for (const [path, body] of send) {
      const r = await call(path, { method: "POST", session: s, account: false, body: JSON.stringify(body) });
      expect(r.status, path).toBe(401);
      expect(await r.json(), path).toMatchObject({ error: "sign_in" });
    }
    // a blocked account is not signed in either
    const b = await makeAccount({ name: "Blocked" });
    await env.DB.prepare("UPDATE writers SET blocked_at = 1 WHERE id = ?1").bind(b.id).run();
    expect((await call("/api/word", { method: "POST", session: s, account: b.cookie, body: JSON.stringify(send[1][1]) })).status).toBe(401);
  });

  it("reading stays open without an account", async () => {
    const s = await session(PHONE_A);
    expect((await call("/api/learn/today")).status).toBe(200);
    expect((await call("/api/word-of-day")).status).toBe(200);
    expect((await call("/api/word/next", { session: s })).status).toBe(204);
    expect((await call("/api/skip", { method: "POST", session: s, body: JSON.stringify({ sentenceId: 1 }) })).status).toBe(200);
    expect((await call("/api/contributors")).status).toBe(200);
  });

  it("what is sent carries the account's id and name, and a consent row says writer:<id>; a name in the body is ignored", async () => {
    const [sid] = await addSentences("Water.");
    const a = await makeAccount({ name: "Lian Mang" });
    const s = await session(PHONE_A), post = (path: string, body: unknown) => call(path, { method: "POST", session: s, account: a.cookie, body: JSON.stringify(body) });
    expect((await post("/api/answer", { sentenceId: sid, paite: "Tui", name: "Impostor" })).status).toBe(200);
    expect((await post("/api/word", { paite: "Mei", english: "Fire", name: "Impostor" })).status).toBe(200);
    expect((await post("/api/proverb/submit", { paite: "Kha khat", english: "One bitter", name: "Impostor" })).status).toBe(200);
    expect((await post("/api/dictionary/fix", { entry: "en|water", suggestion: "Tui | noun", name: "Impostor" })).status).toBe(200);
    expect(await rows("SELECT contributor_name AS n, writer_id AS w FROM answers")).toEqual([{ n: "Lian Mang", w: a.id }]);
    expect(await rows("SELECT contributor_name AS n, writer_id AS w FROM word_submissions")).toEqual([{ n: "Lian Mang", w: a.id }]);
    expect(await rows("SELECT contributor_name AS n, writer_id AS w FROM proverbs")).toEqual([{ n: "Lian Mang", w: a.id }]);
    expect(await rows("SELECT name AS n, writer_id AS w FROM dictionary_fixes")).toEqual([{ n: "Lian Mang", w: a.id }]);
    const c = await rows("SELECT kind, who, who_name FROM consents ORDER BY id");
    expect(c.map((x) => x.kind)).toEqual(["answer", "word_submission", "proverb", "dictionary_fix"]);
    for (const x of c) expect(x).toMatchObject({ who: "writer:" + a.id, who_name: "Lian Mang" });
    expect(await rows("SELECT writer_id FROM writer_phones")).toEqual([{ writer_id: a.id }]);
  });

  it("a reviewer's own entry, sent from their account, goes to the other reviewers (matched by account, not by name)", async () => {
    const rev = await makeAccount({ email: "rev@example.org", name: "A Different Name" });
    const s = await session(PHONE_A);
    await call("/api/word", { method: "POST", session: s, account: rev.cookie, body: JSON.stringify({ paite: "Zuau", english: "Liar" }) });
    await env.DB.prepare("UPDATE word_submissions SET created_at = datetime(?1 / 1000, 'unixepoch')").bind(NOW).run(); // fresh on the test's clock
    const id = (await rows("SELECT id FROM word_submissions"))[0].id;
    const asRev = (email: string) => call("/review/api/words/decide", { method: "POST", body: JSON.stringify({ id, decision: "approve" }) }, fakeDeps({ verifyReviewer: async () => email }));
    const own = await asRev("rev@example.org");
    expect(own.status).toBe(409);
    expect(await own.json()).toMatchObject({ error: "own_submission" });
    expect((await asRev("owner@example.org")).status).toBe(200); // the owner is exempt, as before
  });
});

describe("deleting the account", () => {
  it("removes the ways in and the email, keeps the row and the name on what was given", async () => {
    const a = await makeAccount({ email: "gone@example.org", name: "Pau Gone" });
    await env.DB.batch([
      env.DB.prepare("INSERT INTO account_identities VALUES ('google', 'g-del', ?1, 'gone@example.org', 1)").bind(a.id),
      env.DB.prepare("INSERT INTO writer_passwords VALUES (?1, 'h', 's', 100000, 1)").bind(a.id),
      env.DB.prepare("INSERT INTO writer_phones VALUES (?1, ?2, 1)").bind(PHONE_A, a.id),
      env.DB.prepare("INSERT INTO writer_links (token_hash, writer_id, purpose, expires_at) VALUES ('lk', ?1, 'reset', 9999999999999)").bind(a.id),
      env.DB.prepare("INSERT INTO reviewer_passwords VALUES ('gone@example.org', 'h', 's', 100000, 1)"),
    ]);
    const [sid] = await addSentences("Water.");
    expect((await call("/api/answer", { method: "POST", session: await session(PHONE_A), account: a.cookie, body: JSON.stringify({ sentenceId: sid, paite: "Tui" }) })).status).toBe(200);
    const del = (body: unknown, c = a.cookie) => call("/write/api/account/delete", { method: "POST", headers: { Cookie: c }, body: JSON.stringify(body) });
    expect((await del({})).status).toBe(400);
    expect((await del({ confirm: "delete" })).status).toBe(400);
    expect((await call("/write/api/account/delete", { method: "POST", body: JSON.stringify({ confirm: "DELETE" }) })).status).toBe(401);
    const r = await del({ confirm: "DELETE" });
    expect(r.status).toBe(200);
    expect(r.headers.getSetCookie().join("\n")).toContain("__Host-paite_writer=; ");
    for (const t of ["writer_sessions", "account_identities", "writer_passwords", "writer_phones", "writer_links", "reviewer_passwords"]) expect(await rows(`SELECT 1 FROM ${t}`), t).toHaveLength(0);
    expect(await rows("SELECT id, email, email_verified_at AS v, deleted_at AS d, name FROM writers")).toEqual([{ id: a.id, email: null, v: null, d: NOW, name: "Pau Gone" }]);
    expect(await rows("SELECT contributor_name AS n, writer_id AS w FROM answers")).toEqual([{ n: "Pau Gone", w: a.id }]);
    expect((await call("/write/api/me", { headers: { Cookie: a.cookie } })).status).toBe(401);
    expect((await call("/write/api/login", { method: "POST", body: JSON.stringify({ email: "gone@example.org", password: "whatever1" }) })).status).toBe(401);
  });
});

// ---- the static pages
import signinHtml from "../public/signin.html?raw";
import privacyHtml from "../public/privacy.html?raw";
import deleteHtml from "../public/account/delete.html?raw";
import signinJs from "../public/signin.js?raw";
import accountJs from "../public/account.js?raw";
import wrangler from "../wrangler.jsonc?raw";

describe("the sign-in pages", () => {
  it("carry the same top bar as the server, and are served by the worker where needed", () => {
    const bar = (h: string) => h.slice(h.indexOf('<header class="dtop">'), h.indexOf("</header>") + 9).replace(/\r/g, "");
    expect(bar(signinHtml)).toContain('<a class="dtop-cta" href="/signin">Sign in</a>');
    for (const html of [privacyHtml, deleteHtml]) expect(bar(html)).toBe(bar(signinHtml));
    expect(wrangler).toMatch(/"run_worker_first":[^\]]*"\/auth\/\*"/);
    expect(signinHtml).not.toContain("contributors list");
    expect(signinHtml).not.toContain("One account for writing");
    expect(signinHtml).toContain('href="/privacy"');
  });
  it("write with textContent, never innerHTML, and never put a secret in wrangler.jsonc", () => {
    for (const js of [signinJs, accountJs]) expect(js).not.toContain("innerHTML");
    expect(wrangler).not.toMatch(/GOOGLE_CLIENT_SECRET|FACEBOOK_APP_SECRET|GOOGLE_CLIENT_ID|FACEBOOK_APP_ID/);
  });
});
