import type { Env } from "./types";

/**
 * Daily D1 rows-read alarm (9 Dec 2026).
 *
 * D1 bills rows read past 25B a month. In Dec 2026 a query without an index read ~2M rows per
 * dictionary page and cost $101 before anyone saw it on the bill. This reads the last 24 hours
 * from Cloudflare's analytics (the same data `wrangler d1 insights` shows) and mails the owner
 * when the total passes READS_ALARM, with the three heaviest queries, so a leak is seen within a day.
 *
 * Needs the secret CF_API_TOKEN (an API token with Account Analytics: Read, set by the owner) and
 * the var CF_ACCOUNT_ID. Without them it does nothing.
 */

export const READS_ALARM = 500_000_000; // a day; x30 = 15B a month, still inside the 25B included
const DB_ID = "2f5a853a-51cb-4fe0-bf5a-29ebce3feb12"; // paite-daily (wrangler.jsonc)
const GQL = "https://api.cloudflare.com/client/v4/graphql";

const QUERY = `query d1Reads($accountTag: string, $filter: ZoneWorkersRequestsFilter_InputObject) {
  viewer { accounts(filter: {accountTag: $accountTag}) {
    total: d1AnalyticsAdaptiveGroups(limit: 1000, filter: $filter) { sum { rowsRead } }
    top: d1QueriesAdaptiveGroups(limit: 3, filter: $filter, orderBy: [sum_rowsRead_DESC]) { sum { rowsRead } count dimensions { query } }
  } }
}`;

type Top = { query: string; rowsRead: number; runs: number };
export type ReadsCheck = { rowsRead: number; alarm: boolean; mailed: boolean; top: Top[] };

/** Rows read on the paite-daily database in the 24 hours before `now`, and the three heaviest queries. */
export async function readsLastDay(env: Env, fetcher: typeof fetch, now: number): Promise<{ rowsRead: number; top: Top[] }> {
  const iso = (t: number) => new Date(t).toISOString().slice(0, 19) + "Z";
  const res = await fetcher(GQL, {
    method: "POST",
    headers: { authorization: `Bearer ${env.CF_API_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({
      query: QUERY,
      variables: { accountTag: env.CF_ACCOUNT_ID, filter: { AND: [{ datetimeHour_geq: iso(now - 86_400_000), datetimeHour_leq: iso(now), databaseId: DB_ID }] } },
    }),
  });
  if (!res.ok) throw new Error(`analytics ${res.status}`);
  const body = await res.json<{ data?: { viewer?: { accounts?: { total?: { sum: { rowsRead: number } }[]; top?: { sum: { rowsRead: number }; count: number; dimensions: { query: string } }[] }[] } }; errors?: { message: string }[] | null }>();
  if (body.errors?.length) throw new Error("analytics: " + body.errors.map((e) => e.message).join("; ").slice(0, 300));
  const acc = body.data?.viewer?.accounts?.[0];
  if (!acc) throw new Error("analytics: no account data");
  const rowsRead = (acc.total ?? []).reduce((n, g) => n + (g.sum.rowsRead ?? 0), 0);
  const top = (acc.top ?? []).map((g) => ({ query: g.dimensions.query, rowsRead: g.sum.rowsRead, runs: g.count }));
  return { rowsRead, top };
}

/** The nightly check. null (no job row) when the token is not set. */
export async function checkD1Reads(env: Env, fetcher: typeof fetch, now = Date.now()): Promise<ReadsCheck | null> {
  if (!env.CF_API_TOKEN || !env.CF_ACCOUNT_ID) return null;
  const { rowsRead, top } = await readsLastDay(env, fetcher, now);
  const alarm = rowsRead > READS_ALARM;
  let mailed = false;
  const owners = (env.OWNER_EMAIL ?? "").split(",").map((o) => o.trim()).filter(Boolean);
  if (alarm && env.ALERT_EMAIL && owners.length) {
    const fmt = (n: number) => n.toLocaleString("en-US");
    const lines = top.map((t, i) => `${i + 1}. ${fmt(t.rowsRead)} rows, ${fmt(t.runs)} runs, ${fmt(Math.round(t.rowsRead / Math.max(1, t.runs)))} rows a run\n   ${t.query.replace(/\s+/g, " ").slice(0, 400)}`);
    const text = `D1 (paite-daily) read ${fmt(rowsRead)} rows in the last 24 hours. The alarm is ${fmt(READS_ALARM)}.\n`
      + `About ${fmt(Math.round(rowsRead * 30 / 1e9))} billion a month at this rate; 25 billion are included, then $1 per billion.\n\n`
      + `Heaviest queries:\n${lines.join("\n\n")}\n\n`
      + `Check: npx wrangler d1 insights paite-daily --timePeriod 6h --sort-by reads --sort-type sum`;
    try {
      await env.ALERT_EMAIL.send({ from: "alerts@alerts.lamkalabs.com", to: owners, subject: `Paite Daily: D1 read ${fmt(Math.round(rowsRead / 1e6))}M rows in 24 h`, text: text.slice(0, 4000) });
      mailed = true;
    } catch (e) {
      console.error("d1 reads alarm email failed", e);
    }
  }
  return { rowsRead, alarm, mailed, top: top.map((t) => ({ ...t, query: t.query.slice(0, 120) })) };
}
