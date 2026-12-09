import { env } from "cloudflare:test";
import { beforeEach } from "vitest";
import { forgetPairsCache } from "../src/chat";
import { forgetGlossaryCache, forgetVerifiedCache } from "../src/dictionary";
import { createApp } from "../src/index";
import { resetVoices } from "../src/dictionaryextras";
import { clearGapCache } from "../src/gaps";
import { clearReadersCache } from "../src/readers";
import { clearRulesCache } from "../src/rules";
import { clearSpellingCache } from "../src/spelling";
import { clearWordExtrasCache } from "../src/glossary";
import { clearTodayCache } from "../src/today";
import { forgetSalt } from "../src/visitors";
import { sha256 } from "../src/login";
import { signSession } from "../src/session";
import { normaliseEnglish } from "../src/text";
import type { Deps } from "../src/types";

// Storage is not isolated between tests in this pool version; wipe all tables (children first).
beforeEach(async () => {
  forgetVerifiedCache(); forgetGlossaryCache(); forgetPairsCache();
  // Per-worker caches would carry one test's words into the next.
  clearGapCache(); clearReadersCache(); clearRulesCache(); clearSpellingCache(); clearWordExtrasCache(); clearTodayCache(); forgetSalt(); resetVoices();
  await env.DB.batch(["nw_pictures", "nw_comments", "nw_votes", "nw_proposals", "nw_things", "learner_attempts", "reader_levels", "reading_progress", "elder_answers", "elder_questions", "song_suggestions", "song_lines", "songs", "archive_deposits", "oral_deposits", "oral_segments", "oral_recordings", "consents", "writing_comment_reports", "writing_comments", "writing_log", "writing_read_seen", "writing_reads", "certificates", "campaign_highlights", "campaign_group_counts", "campaign_counts", "writings", "campaigns", "group_counts", "group_members", "groups", "learn_days", "learn_prefs", "writer_phones", "account_identities", "writer_attempts", "writer_links", "writer_sessions", "writer_passwords", "writers", "chat_corrections", "chat_replies", "reviewer_login_attempts", "reviewer_password_links", "reviewer_sessions", "reviewer_passwords", "grammar_checks","recordings", "word_recordings", "chat_wants", "say_voice", "say_requests", "job_locks", "word_submissions", "word_links", "reviewer_applications", "reviewers", "proverb_answers", "proverbs", "glossary", "locks", "skips", "reviewer_phones", "reviews", "exports", "job_runs", "seen", "answers", "sentences", "errors", "events", "visit_stats", "visit_salts"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
  // The wiki database too; chunks first so the FTS delete trigger clears the index.
  await env.WIKI.batch(["kb_source_drafts", "kb_test_results", "kb_test_runs", "kb_tests", "kb_statements", "kb_entities", "kb_entity_history", "kb_links", "kb_article_signs", "kb_article_revs", "kb_articles", "kb_vectors","kb_ask_dismissed", "kb_flags","kb_ask_cache", "kb_asks", "kb_counters", "kb_chunks", "kb_sources"].map((t) => env.WIKI.prepare(`DELETE FROM ${t}`)));
});

export const PHONE_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const PHONE_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
export const PHONE_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
export const NOW = 1_800_000_000_000;

export function fakeDeps(overrides: Partial<Deps> = {}): Deps {
  return {
    verifyTurnstile: async () => true,
    verifyReviewer: async () => null,
    now: () => NOW,
    ...overrides,
  };
}

export async function addSentences(...english: string[]): Promise<number[]> {
  const ids: number[] = [];
  for (const e of english) {
    const r = await env.DB.prepare("INSERT INTO sentences (english, english_key, source) VALUES (?1, ?2, 'test') RETURNING id")
      .bind(e, normaliseEnglish(e))
      .first<{ id: number }>();
    ids.push(r!.id);
  }
  return ids;
}

export function session(phoneId: string): Promise<string> {
  return signSession(phoneId, NOW + 3_600_000, env.SESSION_SECRET);
}

/** The routes that need an account (plan 043). `call` signs these in as a default test account unless a test says `account: false` or brings its own cookie. */
export const SIGN_IN_PATHS = new Set(["/api/answer", "/api/word", "/api/word/meaning", "/api/link", "/api/link/pair", "/api/proverb/answer", "/api/proverb/submit", "/api/record", "/api/word-recordings", "/api/dictionary/fix", "/api/song/suggest", "/api/converse/correct", "/api/new-words/comment", "/api/new-words/picture"]);

/** A writers row with a live session. Returns its id and the Cookie header value that signs a request in as it. */
export async function makeAccount(o: { name?: string; email?: string | null; verified?: boolean; createdAt?: number; id?: number; writerId?: number } = {}): Promise<{ id: number; cookie: string; name: string; token: string }> {
  const name = o.name ?? "Test Writer", email = o.email === undefined ? null : o.email;
  const slug = "t-" + Math.random().toString(16).slice(2, 12);
  const r = o.writerId !== undefined ? { id: o.writerId } : o.id !== undefined
    ? await env.DB.prepare("INSERT OR IGNORE INTO writers (id, email, name, slug, email_verified_at, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6) RETURNING id").bind(o.id, email, name, slug, email && o.verified !== false ? NOW : null, NOW).first<{ id: number }>()
    : await env.DB.prepare("INSERT INTO writers (email, name, slug, email_verified_at, created_at) VALUES (?1, ?2, ?3, ?4, ?5) RETURNING id").bind(email, name, slug, email && o.verified !== false ? NOW : null, NOW).first<{ id: number }>();
  const id = r?.id ?? o.id!;
  const token = o.id !== undefined ? "a".repeat(64) : [...crypto.getRandomValues(new Uint8Array(32))].map((x) => x.toString(16).padStart(2, "0")).join("");
  await env.DB.prepare("INSERT OR IGNORE INTO writer_sessions (token_hash, writer_id, created_at, expires_at) VALUES (?1, ?2, ?3, ?4)").bind(await sha256(token), id, o.createdAt ?? NOW, NOW + 30 * 86_400_000).run();
  return { id, cookie: `__Host-paite_writer=${token}`, name, token };
}
const defaultAccount = () => makeAccount({ id: 9001 }).then((a) => a.cookie);

export async function call(path: string, init: RequestInit & { session?: string; account?: string | false } = {}, deps = fakeDeps()) {
  const headers = new Headers(init.headers);
  if (init.session) headers.set("X-Session", init.session);
  if (init.account) headers.set("Cookie", init.account);
  else if (init.account !== false && init.method === "POST" && !headers.has("Cookie") && SIGN_IN_PATHS.has(path.split("?")[0])) headers.set("Cookie", await defaultAccount());
  if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  return createApp(deps)(new Request(`https://paite.lamkalabs.com${path}`, { ...init, headers }), env);
}
