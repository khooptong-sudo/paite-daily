import { buildScenes, matchChat, recordWant } from "./chat";
import { submitFix } from "./dictionaryedits";
import { handleApply, hashIp } from "./apply";
import { reviewerName } from "./access";
import { ask, flagAnswer } from "./kbask";
import { hideContacts } from "./privacy";
import { converse, correct } from "./converse";
import { getGoal } from "./goal";
import { contributorOfTheDay } from "./today";
import { badgeFor, getContributors } from "./contributors";
import { answersInLastMinute, feedbackFor, mineFor, nextSentence, recordAnswer, sharedSentence, skipSentence, type Register } from "./db";
import { readSession, signSession } from "./session";
import { cleanText, isId, isPhoneId } from "./text";
import { refillOnDemand } from "./refill";
import { nextLinkWord, nextWordToTranslate, submitLink, submitMeaning, submitPair, submitWord } from "./words";
import { submitSongSuggestions } from "./songs";
import { submitProverbAnswer, submitProverbPair } from "./proverbs";
import { submitWordRecording } from "./wordrecordings";
import { nextLine, submitRecording, verifiedCount } from "./recordings";
import { checkGrammar } from "./grammar";
import { checkSpelling } from "./spelling";
import { cleanPlace } from "./places";
import { weekFor } from "./week";
import { streakFor } from "./streak";
import { accountSession } from "./login";
import { json, type Contributor, type Deps, type Env } from "./types";

const DAY_MS = 86_400_000;

async function body(req: Request): Promise<Record<string, unknown>> {
  try {
    const b = await req.json();
    return b && typeof b === "object" ? (b as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** The signed-in account behind a contribution, or null (the route then answers 401 sign_in). Blocked and deleted accounts are not signed in. */
export async function requireContributor(req: Request, env: Env, now: number): Promise<Contributor | null> {
  const a = await accountSession(req, env, now);
  return a ? { writerId: a.writerId, name: a.name } : null;
}

// Everything that stores a person's own words or voice for a queue or the open datasets.
const SIGN_IN_TO_SEND = new Set(["/api/answer", "/api/word", "/api/word/meaning", "/api/link", "/api/link/pair", "/api/proverb/answer", "/api/proverb/submit", "/api/record", "/api/word-recordings", "/api/dictionary/fix", "/api/song/suggest"]);

/**
 * A phone sends something while signed in: link the phone to the account (a phone already linked to another account
 * is left alone) and, the first time, give the phone's earlier unnamed rows the account's name and id.
 */
async function linkPhone(env: Env, phoneId: string, who: Contributor, now: number): Promise<void> {
  const linked = await env.DB.prepare("INSERT OR IGNORE INTO writer_phones (phone_id, writer_id, linked_at) VALUES (?1, ?2, ?3)").bind(phoneId, who.writerId, now).run();
  if (!linked.meta.changes) return;
  // [table, name column, phone column]. Only NULL or blank names are stamped, never an existing one.
  const targets: [string, string, string][] = [
    ["answers", "contributor_name", "phone_id"], ["word_submissions", "contributor_name", "phone_id"],
    ["proverb_answers", "contributor_name", "phone_id"], ["proverbs", "contributor_name", "submitted_by"],
    ["word_links", "contributor_name", "phone_id"], ["dictionary_fixes", "name", "phone_id"],
    ["recordings", "contributor_name", "phone_id"], ["word_recordings", "contributor_name", "phone_id"],
    ["song_suggestions", "contributor_name", "phone_id"],
  ];
  for (const [table, col, phone] of targets) {
    await env.DB.prepare(
      `UPDATE ${table} SET ${col} = ?1, writer_id = ?3 WHERE ${phone} = ?2 AND TRIM(COALESCE(${col}, '')) = ''`,
    ).bind(who.name, phoneId, who.writerId).run();
  }
}

export async function handleContributor(req: Request, env: Env, deps: Deps, ctx?: ExecutionContext): Promise<Response> {
  const { pathname } = new URL(req.url);

  if (pathname === "/api/session" && req.method === "POST") {
    const b = await body(req);
    if (!isPhoneId(b.phoneId) || typeof b.turnstileToken !== "string" || b.turnstileToken.length > 4096) return json({ error: "bad_request" }, 400);
    const ok = await deps.verifyTurnstile(b.turnstileToken, req.headers.get("CF-Connecting-IP"), env);
    if (!ok) return json({ error: "turnstile_failed" }, 403);
    return json({ session: await signSession(b.phoneId, deps.now() + DAY_MS, env.SESSION_SECRET) });
  }

  if (pathname === "/api/apply" && req.method === "POST") return handleApply(req, env, deps, ctx);
  if (pathname === "/api/contributors" && req.method === "GET") return json(await getContributors(env), 200, "public, max-age=300");
  if (pathname === "/api/goal" && req.method === "GET") return json(await getGoal(env), 200, "public, max-age=300");
  if (pathname === "/api/today" && req.method === "GET") {
    const t = await contributorOfTheDay(env, deps.now());
    return t ? json(t, 200, "public, max-age=300") : new Response(null, { status: 204 });
  }

  // The chat demo is for visitors: no session, no Turnstile. The only write is a
  // line somebody asked for and we could not answer, which is deduped by wording.
  if (pathname === "/api/chat/scenes" && req.method === "GET") return json({ scenes: await buildScenes(env) }, 200, "public, max-age=120");
  if (pathname === "/api/chat/match" && req.method === "GET") {
    const q = new URL(req.url).searchParams.get("q") ?? "";
    return json({ match: await matchChat(env, q.slice(0, 200), deps.fetch ?? fetch, deps.now()) }, 200, "public, max-age=60");
  }
  if (pathname === "/api/chat/want" && req.method === "POST") {
    const b = await body(req);
    return (await recordWant(env, b.q)) ? json({ ok: true }) : json({ error: "bad_request" }, 400);
  }

  // The AI-led chat: works with or without the wiki being public. Same visitor key as /api/ask.
  if ((pathname === "/api/converse" || pathname === "/api/converse/correct") && req.method === "POST") {
    const b = await body(req);
    const key = "ip:" + (await hashIp(req.headers.get("CF-Connecting-IP") ?? "unknown", env.SESSION_SECRET));
    if (pathname === "/api/converse") return converse(env, deps.fetch ?? fetch, b, key, deps.now());
    // A correction goes into the review queue as the person's own words, so it needs an account like the other sends.
    const who = await requireContributor(req, env, deps.now());
    return who ? correct(env, b, key, deps.now(), who) : json({ error: "sign_in", message: "Please sign in to send this." }, 401);
  }

  // Which ask endpoint this visitor may use: everyone once WIKI_PUBLIC is "1", before that signed-in reviewers only.
  if (pathname === "/api/ask/mode" && req.method === "GET") {
    if (env.WIKI_PUBLIC === "1") return json({ mode: "public" });
    const email = await deps.verifyReviewer(req, env);
    return json({ mode: email && (await reviewerName(env, email)) ? "review" : null });
  }

  // The wiki answer engine, closed until WIKI_PUBLIC is "1". No session, like the chat.
  if (env.WIKI_PUBLIC === "1" && (pathname === "/api/ask" || pathname === "/api/ask/flag") && req.method === "POST") {
    const b = await body(req);
    const key = "ip:" + (await hashIp(req.headers.get("CF-Connecting-IP") ?? "unknown", env.SESSION_SECRET));
    if (pathname === "/api/ask") { const a = await ask(env, deps.fetch ?? fetch, b.q, { via: "public", key }, deps.now()); return json({ ...a, parts: a.parts.map((p) => ({ ...p, text: hideContacts(p.text) })) }); }
    const f = await flagAnswer(env, b.askId, b.right, b.note, key, deps.now());
    return f === "limited" ? json({ error: "limited", message: "Too many marks just now. Please try again later." }, 429) : f ? json({ ok: true }) : json({ error: "bad_request" }, 400);
  }

  const phoneId = await readSession(req.headers.get("X-Session"), deps.now(), env.SESSION_SECRET);
  if (!phoneId) return json({ error: "no_session" }, 401);
  // Sending needs an account. The name on what is sent is always the account's.
  let who: Contributor | undefined;
  if (req.method === "POST" && SIGN_IN_TO_SEND.has(pathname)) {
    who = (await requireContributor(req, env, deps.now())) ?? undefined;
    if (!who) return json({ error: "sign_in", message: "Please sign in to send this." }, 401);
    await linkPhone(env, phoneId, who, deps.now());
  }

  if (pathname === "/api/next" && req.method === "GET") {
    // ?s=<id>: a sentence shared by Ask a relative. Served when this phone may answer it;
    // otherwise the usual next one, marked so the page can say why.
    const shared = Number(new URL(req.url).searchParams.get("s"));
    if (isId(shared)) {
      const one = await sharedSentence(env.DB, phoneId, shared, deps.now());
      if (one) return json({ ...one, shared: true });
    }
    const s = await nextSentence(env.DB, phoneId, deps.now());
    if (s) return json(isId(shared) ? { ...s, sharedGone: true } : s);
    return (await refillOnDemand(env, deps.now(), ctx)) ? json({ refilling: true }, 202) : new Response(null, { status: 204 });
  }

  if (pathname === "/api/feedback" && req.method === "GET") {
    const after = Number(new URL(req.url).searchParams.get("after"));
    return json({ items: await feedbackFor(env.DB, phoneId, Number.isInteger(after) && after > 0 ? after : 0) });
  }

  if (pathname === "/api/mine" && req.method === "GET") return json(await mineFor(env.DB, phoneId));

  if (pathname === "/api/me" && req.method === "GET") {
    const r = await env.DB.prepare(
      `SELECT (SELECT count(*) FROM answers WHERE phone_id = ?1) AS total,
              (SELECT COALESCE(SUM(status IN ('accepted', 'also_correct')), 0) FROM answers WHERE phone_id = ?1) AS verified,
              (SELECT count(*) FROM word_submissions WHERE phone_id = ?1 AND source = 'word') AS words,
              (SELECT count(*) FROM word_submissions WHERE phone_id = ?1 AND source = 'meaning') AS meanings,
              (SELECT count(*) FROM word_links WHERE phone_id = ?1) AS links,
              (SELECT count(*) FROM proverb_answers WHERE phone_id = ?1) + (SELECT count(*) FROM proverbs WHERE submitted_by = ?1) AS sayings,
              (SELECT count(*) FROM recordings WHERE phone_id = ?1) AS recordings,
              COALESCE(
                (SELECT b.contributor_name FROM answers b WHERE b.phone_id = ?1 AND b.status IN ('accepted', 'also_correct') AND TRIM(COALESCE(b.contributor_name, '')) <> '' ORDER BY b.id DESC LIMIT 1),
                (SELECT w2.contributor_name FROM word_submissions w2 WHERE w2.phone_id = ?1 AND w2.status = 'approved' AND TRIM(COALESCE(w2.contributor_name, '')) <> '' ORDER BY w2.id DESC LIMIT 1)
              ) AS name`,
    ).bind(phoneId).first<{ total: number; verified: number; words: number; meanings: number; links: number; sayings: number; recordings: number; name: string | null }>();
    // One count per section: the puan's share card and each box's "You: N" read these.
    return json({ total: r!.total, verified: r!.verified, words: r!.words, meanings: r!.meanings, links: r!.links, sayings: r!.sayings, recordings: r!.recordings, name: r!.name, badge: badgeFor(r!.verified), streak: await streakFor(env.DB, phoneId, deps.now()) });
  }

  if (pathname === "/api/week" && req.method === "GET") return json(await weekFor(env, phoneId, deps.now()));

  // Hear it: only a phone with a verified sentence gets a line to read aloud.
  if (pathname === "/api/record/next" && req.method === "GET") {
    if ((await verifiedCount(env, phoneId)) < 1) return json({ error: "not_eligible" }, 403);
    const line = await nextLine(env, phoneId);
    return line ? json(line) : new Response(null, { status: 204 });
  }
  if (pathname === "/api/record" && req.method === "POST") return submitRecording(req, env, phoneId, deps.now(), who);
  if (pathname === "/api/word-recordings" && req.method === "POST") return submitWordRecording(req, env, phoneId, deps.now(), who);

  if (pathname === "/api/spelling" && req.method === "POST") return checkSpelling(env, await body(req), deps.now(), phoneId);
  if (pathname === "/api/grammar" && req.method === "POST") return checkGrammar(env, phoneId, await body(req), deps.now(), deps.fetch ?? ((u, i) => fetch(u, i)));

  if (pathname === "/api/word" && req.method === "POST") return submitWord(env, phoneId, await body(req), deps.now(), who);
  if (pathname === "/api/dictionary/fix" && req.method === "POST") return submitFix(env, phoneId, await body(req), deps.now(), who);

  if (pathname === "/api/proverb/answer" && req.method === "POST") return submitProverbAnswer(env, phoneId, await body(req), deps.now(), who);

  if (pathname === "/api/song/suggest" && req.method === "POST") return submitSongSuggestions(env, phoneId, await body(req), deps.now(), who);

  if (pathname === "/api/proverb/submit" && req.method === "POST") return submitProverbPair(env, phoneId, await body(req), deps.now(), who);

  // Old cached pages still ask to save a name: the account name is used now, so there is nothing to do.
  if (pathname === "/api/name" && req.method === "POST") return (await requireContributor(req, env, deps.now())) ? json({ ok: true }) : json({ error: "sign_in", message: "Please sign in." }, 401);

  if (pathname === "/api/word/next" && req.method === "GET") {
    const w = await nextWordToTranslate(env, phoneId);
    return w ? json(w) : new Response(null, { status: 204 });
  }
  if (pathname === "/api/word/meaning" && req.method === "POST") return submitMeaning(env, phoneId, await body(req), deps.now(), who);

  if (pathname === "/api/link/next" && req.method === "GET") {
    const w = await nextLinkWord(env, phoneId);
    return w ? json(w) : new Response(null, { status: 204 });
  }
  if (pathname === "/api/link" && req.method === "POST") return submitLink(env, phoneId, await body(req), who);
  if (pathname === "/api/link/pair" && req.method === "POST") return submitPair(env, phoneId, await body(req), who);

  if (pathname === "/api/skip" && req.method === "POST") {
    const b = await body(req);
    if (!isId(b.sentenceId)) return json({ error: "bad_request" }, 400);
    await skipSentence(env.DB, phoneId, b.sentenceId as number);
    return json({ ok: true });
  }

  if (pathname === "/api/answer" && req.method === "POST") {
    const b = await body(req);
    const paite = cleanText(b.paite, 300);
    const register = (b.register ?? "both") as Register;
    const name = who!.name;
    const blank = b.explanation === undefined || b.explanation === null || (typeof b.explanation === "string" && !b.explanation.trim());
    const explanation = blank ? null : cleanText(b.explanation, 500);
    const place = cleanPlace(b.place);
    if (!isId(b.sentenceId) || !paite || (!blank && !explanation) || place === undefined || !["spoken", "written", "both"].includes(register)) {
      return json({ error: "bad_request" }, 400);
    }
    if ((await answersInLastMinute(env.DB, phoneId)) >= 10) return json({ error: "slow_down" }, 429);
    const result = await recordAnswer(env.DB, { phoneId, sentenceId: b.sentenceId as number, paite, register, name, writerId: who!.writerId, explanation, place }, deps.now());
    return result === "ok" ? json({ ok: true }) : result === "slow" ? json({ error: "slow_down" }, 429) : json({ error: "closed" }, 409);
  }

  return json({ error: "not_found" }, 404);
}
