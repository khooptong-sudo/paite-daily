import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { checkD1Reads, READS_ALARM } from "../src/d1watch";
import type { Env } from "../src/types";

const answer = (rowsRead: number) => async (_url: RequestInfo | URL, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body));
  expect(body.variables.accountTag).toBe("acct");
  expect(body.variables.filter.AND[0].databaseId).toBe("2f5a853a-51cb-4fe0-bf5a-29ebce3feb12");
  expect(new Headers(init?.headers).get("authorization")).toBe("Bearer tok");
  return Response.json({ data: { viewer: { accounts: [{
    total: [{ sum: { rowsRead: rowsRead - 1 } }, { sum: { rowsRead: 1 } }],
    top: [{ sum: { rowsRead }, count: 4, dimensions: { query: "SELECT  *\n FROM reviews" } }],
  }] } }, errors: null });
};

function withMail(extra: Partial<Env> = {}) {
  const sent: { to: unknown; subject: string; text: string }[] = [];
  const e = { ...env, OWNER_EMAIL: "owner@example.com", CF_ACCOUNT_ID: "acct", CF_API_TOKEN: "tok", ALERT_EMAIL: { send: async (m: { to: unknown; subject: string; text: string }) => { sent.push(m); } }, ...extra } as unknown as Env;
  return { e, sent };
}

describe("D1 rows-read alarm", () => {
  it("does nothing without the token", async () => {
    const { e, sent } = withMail({ CF_API_TOKEN: undefined });
    expect(await checkD1Reads(e, (async () => { throw new Error("no call expected"); }) as typeof fetch)).toBeNull();
    expect(sent).toEqual([]);
  });

  it("stays quiet under the alarm", async () => {
    const { e, sent } = withMail();
    const r = await checkD1Reads(e, answer(READS_ALARM - 10) as typeof fetch);
    expect(r).toMatchObject({ rowsRead: READS_ALARM - 10, alarm: false, mailed: false });
    expect(sent).toEqual([]);
  });

  it("mails the owner the total and the heaviest query over the alarm", async () => {
    const { e, sent } = withMail();
    const r = await checkD1Reads(e, answer(3_000_000_000) as typeof fetch);
    expect(r).toMatchObject({ rowsRead: 3_000_000_000, alarm: true, mailed: true });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toEqual(["owner@example.com"]);
    expect(sent[0].subject).toBe("Paite Daily: D1 read 3,000M rows in 24 h");
    expect(sent[0].text).toContain("3,000,000,000 rows");
    expect(sent[0].text).toContain("750,000,000 rows a run");
    expect(sent[0].text).toContain("SELECT * FROM reviews");
  });

  it("fails the job (so the second failure alerts) when the analytics call fails", async () => {
    const { e } = withMail();
    await expect(checkD1Reads(e, (async () => new Response("no", { status: 403 })) as typeof fetch)).rejects.toThrow("analytics 403");
    await expect(checkD1Reads(e, (async () => Response.json({ data: null, errors: [{ message: "not authorized" }] })) as typeof fetch)).rejects.toThrow("not authorized");
  });
});
