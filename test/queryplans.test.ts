import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { syncSiteSources } from "../src/kbsite";
import { createApp } from "../src/index";
import type { Env } from "../src/types";
import { addSentences, fakeDeps, makeAccount, NOW } from "./helpers";

/**
 * Query-plan guard (9 Dec 2026). D1 bills rows read. A query that, for each row, scans a whole
 * table in a correlated subquery costs rows x table rows: one missing index on reviews.sentence_id
 * read ~2M rows per dictionary page and cost $101 in four days.
 *
 * This test opens the public pages and runs the quarter-hourly wiki sync against a seeded database, records
 * every SQL statement they run, asks SQLite for each one's plan, and fails if a correlated
 * subquery scans a table instead of searching an index. Fix a failure with an index (a migration),
 * or rewrite the query so the subquery runs once.
 */

// The pages crawlers and visitors hit most (d1 insights, Dec 2026), and the ones that read lists.
const PAGES = [
  "/", "/api/daily", "/api/word-of-day", "/api/dictionary?q=tui", "/api/dictionary?q=water", "/dictionary", "/dictionary?q=tui",
  "/dictionary/tui", "/dictionary/wordone", "/api/say?q=good%20morning", "/api/chat/scenes", "/proverbs", "/proverbs.json", "/glossary",
  "/same-opposite.json", "/listen", "/contributors", "/rules.json", "/places", "/learn", "/api/learn/today", "/groups", "/groups?kind=school", "/groups/schools", "/groups/clans", "/groups/clans?period=month", "/groups/77", "/api/new-words", "/img/nw/5", "/new-words",
  "/laigelhdan", "/laigelhdan/plan-rule", "/laigelhdan/plan-rule/print", "/laigelhdan.json", "/read", "/elder", "/teach", "/events", "/la", "/books", "/writings", "/state-of-paite", "/sitemap.xml", "/sitemap-pages.xml", "/sitemap-wiki.xml", "/sitemap-proverbs.xml", "/sitemap-dictionary.xml", "/proverbs/1", "/words.tsv", "/wiki", "/wiki/places",
];

type Ran = { sql: string; args: unknown[] };

/** env with a DB that remembers every statement and its bound values. */
function recordingEnv(ran: Map<string, Ran>): Env {
  const db = env.DB;
  const note = (sql: string, args: unknown[]) => { if (!ran.has(sql) || args.length) ran.set(sql, { sql, args }); };
  const wrap = (st: D1PreparedStatement, sql: string): D1PreparedStatement => {
    note(sql, []);
    const bind = st.bind.bind(st);
    (st as { bind: (...a: unknown[]) => D1PreparedStatement }).bind = (...a: unknown[]) => { note(sql, a); return bind(...a); };
    return st;
  };
  const rdb = new Proxy(db, {
    get(t, k) {
      if (k === "prepare") return (sql: string) => wrap(t.prepare(sql), sql);
      const v = (t as unknown as Record<string | symbol, unknown>)[k];
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    },
  });
  return new Proxy(env as Env, { get: (t, k) => (k === "DB" ? rdb : (t as unknown as Record<string | symbol, unknown>)[k]) });
}

const planErrors: string[] = [];
type Step = { id: number; parent: number; detail: string };

/** Plan lines that scan a table inside a correlated subquery (run once per outer row). */
export async function correlatedScans(sql: string, args: unknown[], tag = ""): Promise<string[]> {
  if (!/^\s*(WITH|SELECT)\b/i.test(sql)) return []; // writes are rare; reads are what is billed
  let steps: Step[];
  try {
    // The tag keeps a plan compiled before a schema change out of the statement cache.
    steps = (await env.DB.prepare(`EXPLAIN QUERY PLAN /*${tag}*/ ` + sql).bind(...args).all<Step>()).results;
  } catch (e) {
    planErrors.push(`${String(e).slice(0, 120)} :: ${sql.replace(/\s+/g, " ").slice(0, 120)}`);
    return []; // a statement that needs runtime-only values (e.g. json the page builds); the page run already proved it works
  }
  const byId = new Map(steps.map((s) => [s.id, s]));
  const inCorrelated = (s: Step) => {
    for (let p = byId.get(s.parent); p; p = byId.get(p.parent)) if (/^CORRELATED /.test(p.detail)) return true;
    return false;
  };
  const derived = new Set(steps.map((s) => /^(?:MATERIALIZE|CO-ROUTINE) (\S+)/.exec(s.detail)?.[1]).filter(Boolean));
  return steps
    // An AUTOMATIC index is SQLite building a throwaway index because a real one is missing: it reads the whole
    // table on every run (and hides the scan in small test tables).
    // On a subquery the plan built once (MATERIALIZE/CO-ROUTINE m) it is cheap: the subquery result, not a table.
    .filter((s) => (/USING AUTOMATIC /.test(s.detail) && !derived.has(s.detail.split(" ")[1])) || (/^SCAN /.test(s.detail) && !/^SCAN (CONSTANT ROW|json_each|json_tree)\b/.test(s.detail) && inCorrelated(s)))
    .map((s) => s.detail);
}

async function verified(english: string, paite: string) {
  const [sid] = await addSentences(english);
  const a = await env.DB.prepare("INSERT INTO answers (sentence_id, paite, register, phone_id, status) VALUES (?1, ?2, 'both', 'p', 'accepted') RETURNING id").bind(sid, paite).first<{ id: number }>();
  await env.DB.prepare("INSERT INTO reviews (sentence_id, reviewer_email, decision, accepted_answer_id, final_paite, register) VALUES (?1, 'rev@example.org', 'accept', ?2, ?3, 'spoken')").bind(sid, a!.id, paite).run();
  await env.DB.prepare("UPDATE sentences SET status = 'verified' WHERE id = ?1").bind(sid).run();
}

async function seed() {
  await verified("Good morning.", "Zingsang hoih.");
  await verified("How are you?", "Na dam maw?");
  await verified("I am fine, thank you.", "Ka dam hi, ka lawm hi.");
  await verified("The water is cold.", "Tui a vot hi.");
  await env.DB.prepare("INSERT INTO glossary (paite, english, note, source, reviewed_by, hidden) VALUES ('Wordone', 'first word', NULL, 'test', 'rev@example.org', 0), ('Tui', 'water', NULL, 'test', 'rev@example.org', 0)").run();
  await env.DB.prepare("INSERT INTO proverbs (kind, paite, english, explainer, explainer_en, entered_from, status) VALUES ('idiom', 'Alpha beta', 'Two heads', 'Paite one', 'Sharing brings strength', 'pai2en', 'live')").run();
  // A public school with stored counts, and a thing with a comment and a picture.
  const lead = await makeAccount({ name: "Lead" });
  await env.DB.batch([
    env.DB.prepare("INSERT INTO groups (id, name, code, leader_id, created_at, public, blurb, kind) VALUES (77, 'Plan School', 'ABCDEFGH', ?1, 1, 1, 'A line', 'school')").bind(lead.id),
    env.DB.prepare("INSERT INTO group_members (group_id, writer_id, joined_at) VALUES (77, ?1, 1)").bind(lead.id),
    env.DB.prepare("INSERT INTO group_counts (group_id, sentences_all, month, updated_at) VALUES (77, 3, '2027-01', ?1)").bind(NOW),
    env.DB.prepare("INSERT OR IGNORE INTO style_rules (id, slug, title, body, author, consent, status, created_by, created_at, updated_at) VALUES (1, 'plan-rule', 'Plan rule', 'Body', 'Author', 'given', 'approved', 'rev@example.org', 1, 1)"),
    env.DB.prepare("INSERT OR IGNORE INTO style_examples (id, rule_id, \"right\", wrong, note, ord) VALUES (1, 1, 'a', 'b', 'c', 0)"),
    env.DB.prepare("INSERT INTO nw_things (id, english, status, writer_id, created_at) VALUES (900, 'Plan thing', 'open', ?1, 1)").bind(lead.id),
    env.DB.prepare("INSERT INTO nw_comments (thing_id, writer_id, body, status, created_at) VALUES (900, ?1, 'A comment', 'open', 1)").bind(lead.id),
    env.DB.prepare("INSERT INTO nw_pictures (id, thing_id, writer_id, r2_key, mime, bytes, rights, status, created_at) VALUES (5, 900, ?1, 'nw/900/x', 'image/png', 1, 1, 'open', 1)").bind(lead.id),
  ]);
}

async function statementsRun(): Promise<Map<string, Ran>> {
  const ran = new Map<string, Ran>();
  const e = recordingEnv(ran);
  const app = createApp(fakeDeps());
  for (const p of PAGES) await app(new Request("https://paite.lamkalabs.com" + p), e);
  await syncSiteSources(e, NOW);
  return ran;
}

describe("query plans", () => {
  it("no correlated subquery on a public page or the wiki sync scans a table", async () => {
    await seed();
    const ran = await statementsRun();
    expect(ran.size).toBeGreaterThan(20); // the pages really ran queries
    const bad: string[] = [];
    for (const { sql, args } of ran.values()) {
      const scans = await correlatedScans(sql, args);
      if (scans.length) bad.push(`${scans.join(", ")}\n  in: ${sql.replace(/\s+/g, " ").slice(0, 300)}`);
    }
    expect(bad, "correlated subqueries that scan a table (add an index or run the subquery once):\n" + bad.join("\n")).toEqual([]);
  });

  it("catches the 8 Dec 2026 bug: reviews looked up by sentence without its index", async () => {
    await seed();
    await env.DB.prepare("DROP INDEX reviews_by_sentence").run();
    try {
      const ran = await statementsRun();
      const hits: string[] = [];
      for (const { sql, args } of ran.values()) hits.push(...await correlatedScans(sql, args, "no-index"));
      expect(hits.some((h) => /^(SCAN r\b|SEARCH r USING AUTOMATIC)/.test(h)), JSON.stringify({ hits, planErrors: planErrors.slice(0, 8) })).toBe(true);
    } finally {
      await env.DB.prepare("CREATE INDEX IF NOT EXISTS reviews_by_sentence ON reviews (sentence_id, id)").run();
    }
  });
});
