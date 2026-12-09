import { activeReviewers } from "./access";
import { json, type Env } from "./types";

const PAGE = 100;
/** One page of accounts for the admin list. Every per-row lookup is a SEARCH on an index (see test/adminusers.test.ts). */
export const USERS_SQL = `SELECT w.id, w.name, w.email, w.email_verified_at, w.created_at,
  (SELECT group_concat(provider) FROM account_identities i WHERE i.writer_id = w.id) AS providers,
  EXISTS (SELECT 1 FROM writer_passwords p WHERE p.writer_id = w.id) AS has_password,
  (SELECT MAX(s.created_at) FROM writer_sessions s WHERE s.writer_id = w.id) AS last_sign_in
FROM writers w WHERE w.deleted_at IS NULL AND w.id < ?1 ORDER BY w.id DESC LIMIT ${PAGE + 1}`;

type Row = { id: number; name: string; email: string | null; email_verified_at: number | null; created_at: number; providers: string | null; has_password: number; last_sign_in: number | null };

export async function listUsers(env: Env, beforeParam: string | null): Promise<Response> {
  const before = /^\d{1,15}$/.test(beforeParam ?? "") ? Number(beforeParam) : Number.MAX_SAFE_INTEGER;
  const [{ results }, total, reviewers] = await Promise.all([
    env.DB.prepare(USERS_SQL).bind(before).all<Row>(),
    env.DB.prepare("SELECT count(*) AS n FROM writers WHERE deleted_at IS NULL").first<{ n: number }>(),
    activeReviewers(env),
  ]);
  const staff = new Set(reviewers.map((r) => r.email));
  const rows = results.slice(0, PAGE);
  return json({
    total: total?.n ?? 0,
    users: rows.map((r) => ({
      id: r.id, name: r.name, email: r.email, emailVerified: r.email_verified_at !== null,
      signIn: [...(r.providers ? r.providers.split(",").sort() : []), ...(r.has_password && r.email ? ["email"] : [])],
      joined: r.created_at, lastSignIn: r.last_sign_in,
      reviewer: r.email_verified_at !== null && !!r.email && staff.has(r.email.toLowerCase()),
    })),
    next: results.length > PAGE ? rows[rows.length - 1].id : null,
  });
}
