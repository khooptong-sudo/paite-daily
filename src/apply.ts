import { activeReviewers, isOwner } from "./access";
import { createPasswordLink, INVITE_MS } from "./login";
import { cleanText, isId } from "./text";
import { json, type Deps, type Env } from "./types";

const LIMIT_PER_DAY = 5;
const OK = () => json({ ok: true });
export const owners = (env: Env) => (env.OWNER_EMAIL ?? "").split(",").map((o) => o.trim()).filter(Boolean);
const oneLine = (s: string) => s.replace(/\s+/g, " ");

export async function hashIp(ip: string, secret: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${secret}:${ip}`));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function mail(env: Env, to: string | string[], subject: string, text: string): Promise<boolean> {
  if (!env.ALERT_EMAIL || (Array.isArray(to) && !to.length)) return false;
  try {
    await env.ALERT_EMAIL.send({ from: "alerts@alerts.lamkalabs.com", to, subject: oneLine(subject), text });
    return true;
  } catch (e) {
    console.error("apply email", e);
    return false;
  }
}

// POST /api/apply (public). Every success path returns the same body so status is never revealed.
export async function handleApply(req: Request, env: Env, deps: Deps, ctx?: ExecutionContext): Promise<Response> {
  let b: Record<string, unknown> = {};
  try { b = (await req.json()) as Record<string, unknown>; } catch {}
  if (!b || typeof b !== "object" || typeof b.turnstileToken !== "string") return json({ error: "bad_request" }, 400);
  const ip = req.headers.get("CF-Connecting-IP");
  if (!(await deps.verifyTurnstile(b.turnstileToken, ip, env))) return json({ error: "turnstile_failed" }, 403);
  const name = cleanText(b.name, 80);
  const email = cleanText(b.email, 120)?.toLowerCase();
  const blankNote = b.note === undefined || b.note === null || (typeof b.note === "string" && !b.note.trim());
  const note = blankNote ? null : cleanText(b.note, 300);
  if (!name || !email || !/^[^\s@<>,;"']+@[^\s@<>,;"']+\.[^\s@<>,;"']+$/.test(email) || (!blankNote && !note)) return json({ error: "bad_request" }, 400);

  const ipHash = await hashIp(ip ?? "unknown", env.SESSION_SECRET);
  const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM reviewer_applications WHERE ip_hash = ?1 AND created_at >= datetime('now', '-1 day')").bind(ipHash).first<{ n: number }>();
  if ((recent?.n ?? 0) >= LIMIT_PER_DAY) return json({ error: "slow_down" }, 429);

  if ((await activeReviewers(env)).some((r) => r.email === email)) return OK();
  const ins = await env.DB.prepare("INSERT OR IGNORE INTO reviewer_applications (name, email, note, ip_hash) VALUES (?1, ?2, ?3, ?4)").bind(name, email, note, ipHash).run();
  if (!ins.meta.changes) return OK();
  const sent = mail(env, owners(env), `Paite Daily: reviewer application from ${name}`, `Name: ${name}\nEmail: ${email}\nNote: ${note ?? ""}\n\nhttps://paite.lamkalabs.com/review`);
  if (ctx) ctx.waitUntil(sent); else await sent;
  return OK();
}

const APPROVED_TEXT = (link: string) => `You are now a Paite Daily reviewer. How to start:

1. Open this link and choose a password. It works once, for 7 days:
   ${link}
2. After that, sign in at https://paite.lamkalabs.com/review with this email address and your password.
3. If the link has run out or you forget the password, choose "Set or reset my password" on the sign-in page.

What the buttons do:
- Accept: keep this answer as the right translation.
- Also correct: keep another answer as a variant.
- Reject all: none of the answers is right.
- Retire: remove a bad sentence from the list.
- Undo: take back your last decision.

On a laptop, press A (accept), R (reject all), U (undo) and ? (help).
You stay signed in for 30 days on each device.
Open /review once on the phone you use to translate, to get the Endiktu badge.
A daily email tells you how many answers wait.
`;

// Mail a fresh 7-day set-password link. The link is returned only when the mail did not go, so the owner can pass it on.
async function invite(env: Env, to: string, now: number): Promise<Response> {
  const link = await createPasswordLink(env, to, now, INVITE_MS);
  const emailed = await mail(env, to, "You are now a Paite Daily reviewer", APPROVED_TEXT(link));
  return json(emailed ? { ok: true, emailed } : { ok: true, emailed, link });
}

// Owner-only application and reviewer management. The caller has already checked the reviewer; this checks owner.
export async function handleOwnerReview(pathname: string, method: string, b: Record<string, unknown>, env: Env, email: string, now: number): Promise<Response | null> {
  const mine = ["/review/api/applications", "/review/api/applications/decide", "/review/api/reviewers", "/review/api/reviewers/remove", "/review/api/reviewers/add", "/review/api/reviewers/invite"];
  if (!mine.includes(pathname)) return null;
  if (!isOwner(env, email)) return json({ error: "owner_only" }, 403);

  if (pathname === "/review/api/applications" && method === "GET") {
    const { results } = await env.DB.prepare("SELECT id, name, email, note, created_at FROM reviewer_applications WHERE status = 'pending' ORDER BY id").all();
    return json({ applications: results });
  }
  if (pathname === "/review/api/applications/decide" && method === "POST") {
    if (!isId(b.id) || (b.decision !== "approve" && b.decision !== "decline")) return json({ error: "bad_request" }, 400);
    const app = await env.DB.prepare("SELECT name, email FROM reviewer_applications WHERE id = ?1 AND status = 'pending'").bind(b.id).first<{ name: string; email: string }>();
    if (!app) return json({ error: "not_found" }, 404);
    const approve = b.decision === "approve";
    const mark = env.DB.prepare("UPDATE reviewer_applications SET status = ?2, decided_at = datetime('now'), decided_by = ?3 WHERE id = ?1 AND status = 'pending'").bind(b.id, approve ? "approved" : "declined", email);
    if (!approve) { await mark.run(); return json({ ok: true }); }
    const to = app.email.toLowerCase();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO reviewers (email, name, added_by) VALUES (?1, ?2, ?3) ON CONFLICT (email) DO UPDATE SET name = excluded.name, removed_at = NULL, added_by = excluded.added_by").bind(to, app.name, email),
      mark,
    ]);
    return json({ ok: true, emailed: await mail(env, to, "You are now a Paite Daily reviewer", APPROVED_TEXT(await createPasswordLink(env, to, now, INVITE_MS))) });
  }
  if (pathname === "/review/api/reviewers" && method === "GET") {
    const rs = await activeReviewers(env);
    const { results } = await env.DB.prepare("SELECT r.email, r.added_at, p.email IS NOT NULL AS has_password FROM reviewers r LEFT JOIN reviewer_passwords p ON p.email = lower(r.email) WHERE r.removed_at IS NULL").all<{ email: string; added_at: string; has_password: number }>();
    const extra = new Map(results.map((x) => [x.email.toLowerCase(), x]));
    const out = rs.map((r) => { const x = r.source === "db" ? extra.get(r.email) : undefined; return x ? { ...r, hasPassword: !!x.has_password, addedAt: x.added_at } : r; });
    return json({ reviewers: out.sort((a, c) => a.name.localeCompare(c.name)) });
  }
  if (pathname === "/review/api/reviewers/add" && method === "POST") {
    const to = cleanText(b.email, 120)?.toLowerCase();
    const name = cleanText(b.name, 80);
    if (!to || !name || !/^[^\s@<>,;"']+@[^\s@<>,;"']+\.[^\s@<>,;"']+$/.test(to)) return json({ error: "bad_request" }, 400);
    if ((await activeReviewers(env)).some((r) => r.email === to)) return json({ error: "already_reviewer", message: "Already a reviewer." }, 409);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO reviewers (email, name, added_by) VALUES (?1, ?2, ?3) ON CONFLICT (email) DO UPDATE SET name = excluded.name, removed_at = NULL, added_by = excluded.added_by").bind(to, name, email),
      env.DB.prepare("UPDATE reviewer_applications SET status = 'approved', decided_at = datetime('now'), decided_by = ?2 WHERE lower(email) = ?1 AND status = 'pending'").bind(to, email),
    ]);
    return invite(env, to, now);
  }
  if (pathname === "/review/api/reviewers/invite" && method === "POST") {
    if (typeof b.email !== "string" || !b.email.trim()) return json({ error: "bad_request" }, 400);
    const target = b.email.trim().toLowerCase();
    const r = (await activeReviewers(env)).find((x) => x.email === target);
    if (!r) return json({ error: "not_found" }, 404);
    if (r.source !== "db") return json({ error: "secret_only", message: "Only reviewers added here can be invited again." }, 400);
    return invite(env, target, now);
  }
  if (pathname === "/review/api/reviewers/remove" && method === "POST") {
    if (typeof b.email !== "string" || !b.email.trim()) return json({ error: "bad_request" }, 400);
    const target = b.email.trim().toLowerCase();
    if (isOwner(env, target)) return json({ error: "cannot_remove_owner", message: "Owners cannot be removed." }, 400);
    const r = (await activeReviewers(env)).find((x) => x.email === target);
    if (!r) return json({ error: "not_found" }, 404);
    if (r.source !== "db") return json({ error: "secret_only", message: "This reviewer is set in the REVIEWERS secret. Remove them there." }, 400);
    await env.DB.prepare("UPDATE reviewers SET removed_at = datetime('now') WHERE email = ?1 AND removed_at IS NULL").bind(target).run();
    return json({ ok: true, message: "Removed. This also overrides the REVIEWERS secret: they can no longer review." });
  }
  return json({ error: "not_found" }, 404);
}
