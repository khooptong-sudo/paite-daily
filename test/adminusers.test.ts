import { describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { USERS_SQL } from "../src/adminusers";
import { call, makeAccount, NOW } from "./helpers";

const OWNER = "owner@example.org";
const H = { "X-Admin": "1", Origin: "https://paite.lamkalabs.com" };

async function ownerCookie(): Promise<string> {
  const token = "b".repeat(64);
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  await env.DB.prepare("INSERT INTO admin_links (token_hash, email, expires_at) VALUES (?1, ?2, ?3)").bind(hash, OWNER, NOW + 60_000).run();
  const r = await call("/admin/api/password/set", { method: "POST", headers: H, body: JSON.stringify({ token, password: "correct horse" }) });
  return r.headers.get("Set-Cookie")!.split(";")[0];
}
type Page = { total: number; users: Record<string, unknown>[]; next: number | null };

describe("admin users list", () => {
  it("refuses signed-out people and ordinary accounts", async () => {
    expect((await call("/admin/api/users")).status).toBe(401);
    const a = await makeAccount({ email: "plain@example.org" });
    expect((await call("/admin/api/users", { headers: { Cookie: a.cookie } })).status).toBe(401);
  });

  it("lists newest first with the fields, sign-in methods, total, and pages by id", async () => {
    const cookie = await ownerCookie();
    const a = await makeAccount({ name: "Ann Writer", email: "ann@example.org" });
    const b = await makeAccount({ name: "Bob Unverified", email: "bob@example.org", verified: false });
    await env.DB.prepare("INSERT INTO account_identities (provider, subject, writer_id, created_at) VALUES ('google', 'g-1', ?1, ?2)").bind(a.id, NOW).run();
    await env.DB.prepare("INSERT INTO writer_passwords (writer_id, hash, salt, iterations, updated_at) VALUES (?1, 'SECRETHASH', 'SECRETSALT', 1, ?2)").bind(a.id, NOW).run();
    for (let i = 0; i < 101; i++) await makeAccount({ name: `Filler ${i}` });

    const r = await call("/admin/api/users", { headers: { Cookie: cookie } });
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const text = await r.text();
    expect(text).not.toMatch(/SECRET|hash|salt|token/i);
    const p1 = JSON.parse(text) as Page;
    expect(p1.users).toHaveLength(100);
    expect(p1.total).toBeGreaterThanOrEqual(103);
    expect(p1.users[0].id as number).toBeGreaterThan(p1.users[99].id as number);
    expect(p1.next).toBe(p1.users[99].id);
    expect(Object.keys(p1.users[0]).sort()).toEqual(["email", "emailVerified", "id", "joined", "lastSignIn", "name", "reviewer", "signIn"]);

    const p2 = await (await call(`/admin/api/users?before=${p1.next}`, { headers: { Cookie: cookie } })).json() as Page;
    expect(p2.users.every((u) => (u.id as number) < p1.next!)).toBe(true);
    const all = [...p1.users, ...p2.users];
    const ann = all.find((u) => u.id === a.id)!, bob = all.find((u) => u.id === b.id)!;
    expect(ann).toMatchObject({ name: "Ann Writer", email: "ann@example.org", emailVerified: true, signIn: ["google", "email"], joined: NOW, lastSignIn: NOW, reviewer: false });
    expect(bob).toMatchObject({ emailVerified: false, signIn: [] });
  });

  it("the page query searches indexes inside its subqueries", async () => {
    const { results } = await env.DB.prepare("EXPLAIN QUERY PLAN " + USERS_SQL).bind(1e15).all<{ detail: string }>();
    const plans = results.map((x) => x.detail);
    expect(plans.some((d) => /SEARCH w /.test(d) || /SCAN w/.test(d))).toBe(true);
    expect(plans.filter((d) => /^SCAN/.test(d) && !/^SCAN w\b/.test(d))).toEqual([]);
    expect(plans.some((d) => /SEARCH s USING (COVERING )?INDEX writer_sessions_by_writer/.test(d))).toBe(true);
  });
});
