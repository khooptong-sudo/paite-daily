import { isOwner, reviewerName } from "./access";
import { forgetGlossaryCache } from "./dictionary";
import { handleGroupsReview } from "./groupboards";
import { handleCertificatesReview } from "./certificates";
import { uploadImage } from "./images";
import { handleBooksReview } from "./books";
import { handleOwnerReview } from "./apply";
import { handleLogin } from "./login";
import { failingJobs } from "./export";
import { waitingCounts } from "./digest";
import { reviewDashboard } from "./dashboard";
import { REQUIRED_REVIEWERS, decideProverbAnswer, decideProverbPair, getProverbReviewList, ownSaying, skipProverbSaying, undoProverbReview } from "./proverbreview";
import { saveProverbReview } from "./proverbcard";

/**
 * Two body shapes reach the saying endpoints. The older one is {id, accept},
 * which the reviewer page still posts. The newer one is {id, decision,
 * finalPaite, note} and carries a correction. Null means the body was unusable.
 */
function readProverbDecision(b: Record<string, unknown>) {
  if (!isId(b.id)) return null;
  const decision = ["accept", "reject", "variant"].includes(b.decision as string)
    ? (b.decision as "accept" | "reject" | "variant")
    : undefined;
  if (typeof b.accept !== "boolean" && !decision) return null;
  if (b.finalPaite !== undefined && typeof b.finalPaite !== "string") return null;
  if (b.finalEnglish !== undefined && typeof b.finalEnglish !== "string") return null;
  if (b.note !== undefined && typeof b.note !== "string") return null;
  return {
    accept: b.accept === true,
    opts: {
      decision,
      finalPaite: b.finalPaite as string | undefined,
      finalEnglish: b.finalEnglish as string | undefined,
      note: b.note as string | undefined,
    },
  };
}
import { getGlossaryForReview } from "./glossary";
import { cap, cleanText, isId, isIdList, isPhoneId } from "./text";
import { recentErrors } from "./observability";
import { handleVisitorsApi } from "./visitors";
import { handleWords } from "./words";
import { handleRecordingReview } from "./recordings";
import { handleSayVoiceReview } from "./sayvoice";
import { handleOralReview } from "./oral";
import { handleElderReview } from "./elder";
import { handleAttemptsReview } from "./attempts";
import { handleNewWordsReview } from "./newwords";
import { handleStyleReview } from "./laigelhdan";
import { handleWordRecordingReview } from "./wordrecordings";
import { checkGrammar } from "./grammar";
import { checkSpelling } from "./spelling";
import { getRules } from "./rules";
import { NOT_OWN_SENTENCE, claimNext, decide, skipCard, undo, type Decision } from "./reviewdb";
import { whoReviews } from "./own";
import { handleWikiApi } from "./kbapi";
import { ask, flagAnswer } from "./kbask";
import { handleWritingsReview } from "./writings";
import { handleSongsReview } from "./songs";
import { handleMyReviews } from "./myreviews";
import { handleDictionaryReview } from "./dictionaryedits";
import { json, type Deps, type Env } from "./types";

export async function handleReview(req: Request, env: Env, deps: Deps, ctx?: ExecutionContext): Promise<Response> {
  const { pathname, origin } = new URL(req.url);
  // The session cookie is SameSite=Strict; this refuses a cross-site POST as well, whatever the browser does with cookies.
  const from = req.headers.get("Origin");
  if (req.method === "POST" && from !== null && from !== origin) return json({ error: "cross_site" }, 403);
  const login = await handleLogin(req, env, deps, pathname, ctx);
  if (login) return login;
  const email = await deps.verifyReviewer(req, env);
  if (!email) return json({ error: "sign_in" }, 401);
  if (!(await reviewerName(env, email))) return json({ error: "not_a_reviewer" }, 403);
  // A picture for long-form writing: raw bytes, so it is handled before the JSON body is read.
  if (pathname === "/review/api/img" && req.method === "POST") return await uploadImage(req, env, `r:${email}`, deps.now());
  // Books: PDF parts arrive as raw bytes (PUT), so these routes read their own body.
  if (pathname.startsWith("/review/api/books/")) return await handleBooksReview(req, env, deps, email.toLowerCase(), pathname.slice("/review/api/books".length));
  let b: Record<string, unknown> = {};
  if (req.method === "POST") { try { const j = await req.json(); if (j && typeof j === "object" && !Array.isArray(j)) b = j as Record<string, unknown>; } catch {} }
  // Who is reviewing, so their own submissions go to the other reviewers (own.ts).
  const me = await whoReviews(env, email, deps.now());
  const OWN = () => json({ error: "own_submission", message: "This is your own submission. Another reviewer will check it." }, 409);

  if (pathname.startsWith("/review/api/writings/")) {
    const r = await handleWritingsReview(env, deps, email.toLowerCase(), req.method, pathname.slice("/review/api/writings".length), new URL(req.url).searchParams, b, ctx);
    if (r) return r;
  }
  if (pathname === "/review/api/songs" || pathname.startsWith("/review/api/songs/")) {
    const r = await handleSongsReview(env, email.toLowerCase(), req.method, pathname.slice("/review/api/songs".length), b, deps.now());
    if (r) return r;
  }
  if (pathname === "/review/api/mine" || pathname.startsWith("/review/api/mine/")) {
    const r = await handleMyReviews(env, email, isOwner(env, email.toLowerCase()), req.method, pathname.slice("/review/api/mine".length), new URL(req.url).searchParams, b);
    if (r) return r;
  }
  const owned = await handleOwnerReview(pathname, req.method, b, env, email, deps.now());
  if (owned) return owned;
  if (pathname.startsWith("/review/api/wiki/")) {
    const r = await handleWikiApi(env, req.method, pathname.slice("/review/api/wiki".length), new URL(req.url).searchParams, b, { email: email.toLowerCase(), owner: isOwner(env, email.toLowerCase()) }, deps.now(), deps.fetch ?? fetch);
    if (r) return r;
  }
  if (pathname === "/review/api/ask" && req.method === "POST") return json(await ask(env, deps.fetch ?? fetch, b.q, { via: "review", key: "rev:" + email.toLowerCase() }, deps.now()));
  if (pathname === "/review/api/ask/flag" && req.method === "POST") {
    return (await flagAnswer(env, b.askId, b.right, b.note, "rev:" + email.toLowerCase(), deps.now())) ? json({ ok: true }) : json({ error: "bad_request" }, 400);
  }

  if (pathname === "/review/api/rules" && req.method === "GET") return json({ rules: await getRules(env, deps.now()) });
  if (pathname === "/review/api/spelling" && req.method === "POST") return checkSpelling(env, b, deps.now());
  if (pathname === "/review/api/grammar" && req.method === "POST") return checkGrammar(env, email.toLowerCase(), b, deps.now(), deps.fetch ?? ((u, i) => fetch(u, i)));

  const heardWord = await handleWordRecordingReview(req, pathname, b, env, email, me);
  if (heardWord) return heardWord;
  const sv = await handleSayVoiceReview(req, pathname, b, env, email, deps.now());
  if (sv) return sv;
  const heard = await handleRecordingReview(req, pathname, b, env, email, me);
  if (heard) return heard;
  const oral = await handleOralReview(req, pathname, b, env, email, deps.now());
  if (oral) return oral;
  const elder = await handleElderReview(req, pathname, b, env, email, me);
  if (elder) return elder;
  const attempts = await handleAttemptsReview(req, pathname, b, env, email, me);
  if (attempts) return attempts;
  const newWords = await handleNewWordsReview(req, pathname, b, env, email, me);
  if (newWords) return newWords;
  const style = await handleStyleReview(req, pathname, b, env, email, me);
  if (style) return style;

  const certs = await handleCertificatesReview(pathname, req.method, b, env, email, deps.now());
  if (certs) return certs;
  const groups = await handleGroupsReview(pathname, req.method, b, env);
  if (groups) return groups;

  const words = await handleWords(pathname, req.method, b, env, email, me);
  if (words) return words;

  if (pathname === "/review/api/next" && req.method === "GET") {
    const card = await claimNext(env.DB, email, deps.now(), me);
    return card ? json(card) : new Response(null, { status: 204 });
  }
  if (pathname === "/review/api/queue" && req.method === "GET") return json({ waiting: (await waitingCounts(env.DB, email, deps.now(), me)).answers });
  if (pathname === "/review/api/dashboard" && req.method === "GET") return json(await reviewDashboard(env.DB, email, deps.now(), me));
  // Pass on this sentence without deciding it: it stays in the queue for others.
  if (pathname === "/review/api/skip" && req.method === "POST") {
    if (!isId(b.sentenceId)) return json({ error: "bad_request" }, 400);
    const skipped = await skipCard(env.DB, email, b.sentenceId as number, deps.now());
    return skipped ? json({ ok: true }) : json({ error: "not_found" }, 404);
  }
  if (pathname === "/review/api/glossary" && req.method === "GET") return json({ entries: await getGlossaryForReview(env) });
  // Dictionary searches that found no word, most searched first: words to add next.
  if (pathname === "/review/api/dictionary/misses" && req.method === "GET") {
    const { results } = await env.DB.prepare("SELECT q, shown, count, first_at, last_at FROM dictionary_misses WHERE done = 0 ORDER BY count DESC, last_at DESC LIMIT 60").all();
    return json({ misses: results });
  }
  if (pathname.startsWith("/review/api/dictionary/") && !pathname.startsWith("/review/api/dictionary/misses/done") && pathname !== "/review/api/dictionary/misses") {
    const r = await handleDictionaryReview(req, env, email.toLowerCase(), pathname.slice("/review/api/dictionary".length), b, deps.now());
    if (r) return r;
  }
  if (pathname === "/review/api/dictionary/misses/done" && req.method === "POST") {
    if (typeof b.q !== "string" || !b.q || b.q.length > 80) return json({ error: "bad_request" }, 400);
    const r = await env.DB.prepare("UPDATE dictionary_misses SET done = 1 WHERE q = ?1").bind(b.q).run();
    return r.meta.changes ? json({ ok: true }) : json({ error: "not_found" }, 404);
  }
  if (pathname === "/review/api/glossary/hide" && req.method === "POST") {
    if (!isId(b.id) || (b.hidden !== undefined && typeof b.hidden !== "boolean")) return json({ error: "bad_request" }, 400);
    const hidden = b.hidden === false ? 0 : 1;
    const r = await env.DB.prepare("UPDATE glossary SET hidden = ?2 WHERE id = ?1").bind(b.id, hidden).run();
    forgetGlossaryCache();
    return r.meta.changes ? json({ ok: true, hidden: hidden === 1 }) : json({ error: "not_found" }, 404);
  }
  // A word that is already in the list can be wrong. A reviewer fixes it here.
  if (pathname === "/review/api/glossary/edit" && req.method === "POST") {
    const paite = cleanText(b.paite, 60), english = cleanText(b.english, 120);
    const blankNote = b.note === undefined || b.note === null || (typeof b.note === "string" && !b.note.trim());
    const note = blankNote ? null : cleanText(b.note, 200);
    if (!isId(b.id) || !paite || !english || (!blankNote && !note)) return json({ error: "bad_request" }, 400);
    try {
      const r = await env.DB.prepare("UPDATE glossary SET paite = ?2, english = ?3, note = ?4, edited_by = ?5, edited_at = datetime('now') WHERE id = ?1")
        .bind(b.id, cap(paite), cap(english), note, email).run();
      forgetGlossaryCache();
      return r.meta.changes ? json({ ok: true }) : json({ error: "not_found" }, 404);
    } catch (e) {
      // The unique index on (word, meaning) refuses a correction that copies an existing row.
      // D1 words it "UNIQUE constraint failed: index 'glossary_unique'", so match the short form.
      if (/UNIQUE constraint failed/i.test(String(e))) return json({ error: "duplicate", message: "That word and meaning are already in the list." }, 409);
      throw e;
    }
  }
  // Sayings: the lane that was missing. Candidates and whole submitted pairs, listed.
  if (pathname === "/review/api/proverbs" && req.method === "GET") return json(await getProverbReviewList(env, email, deps.now(), me));
  if (pathname === "/review/api/proverbs/answer" && req.method === "POST") {
    const d = readProverbDecision(b);
    if (d === null) return json({ error: "bad_request" }, 400);
    const of = await env.DB.prepare("SELECT proverb_id FROM proverb_answers WHERE id = ?1").bind(b.id).first<{ proverb_id: number }>();
    if (of && (await ownSaying(env, me, of.proverb_id))) return OWN();
    const r = await decideProverbAnswer(env, email, b.id as number, d.accept, d.opts);
    if (r === "not_found") return json({ error: "not_found" }, 404);
    if (r === "duplicate") return json({ error: "duplicate", message: "That line already belongs to another saying." }, 409);
    return json({ ok: true, waiting: r === "waiting", required: REQUIRED_REVIEWERS });
  }
  // The contributor's choice of proverb or idiom is a guess; the reviewer may correct it.
  if (pathname === "/review/api/proverbs/kind" && req.method === "POST") {
    if (!isId(b.proverbId) || !["proverb", "idiom"].includes(b.kind as string)) return json({ error: "bad_request" }, 400);
    const r = await env.DB.prepare("UPDATE proverbs SET kind = ?2 WHERE id = ?1").bind(b.proverbId, b.kind).run();
    return r.meta.changes ? json({ ok: true }) : json({ error: "not_found" }, 404);
  }
  if (pathname === "/review/api/proverbs/undo" && req.method === "POST") {
    if (!isId(b.proverbId)) return json({ error: "bad_request" }, 400);
    const ok = await undoProverbReview(env, email, b.proverbId as number);
    return ok ? json({ ok: true }) : json({ error: "nothing_to_undo" }, 404);
  }
  if (pathname === "/review/api/proverbs/skip" && req.method === "POST") {
    if (!isId(b.proverbId)) return json({ error: "bad_request" }, 400);
    const ok = await skipProverbSaying(env, email, b.proverbId as number, deps.now());
    return ok ? json({ ok: true }) : json({ error: "not_found" }, 404);
  }
  // Whole card: accept one line (with a correction if the reviewer made one), keep
  // others as variants, reject the rest, or reject all, or retire the saying.
  if (pathname === "/review/api/proverbs/save" && req.method === "POST") {
    if (!isId(b.proverbId)) return json({ error: "bad_request" }, 400);
    if (b.acceptAnswerId !== undefined && !isId(b.acceptAnswerId)) return json({ error: "bad_request" }, 400);
    if (b.finalPaite !== undefined && typeof b.finalPaite !== "string") return json({ error: "bad_request" }, 400);
    if (b.finalEnglish !== undefined && typeof b.finalEnglish !== "string") return json({ error: "bad_request" }, 400);
    if (b.note !== undefined && typeof b.note !== "string") return json({ error: "bad_request" }, 400);
    if (b.alsoCorrect !== undefined && !isIdList(b.alsoCorrect)) return json({ error: "bad_request" }, 400);
    if (await ownSaying(env, me, b.proverbId as number)) return OWN();
    const r = await saveProverbReview(env, email, {
      proverbId: b.proverbId as number,
      acceptAnswerId: b.acceptAnswerId as number | undefined,
      finalPaite: b.finalPaite as string | undefined,
      finalEnglish: b.finalEnglish as string | undefined,
      alsoCorrect: b.alsoCorrect as number[] | undefined,
      variantEdits: b.variantEdits as Record<string, string> | undefined,
      note: b.note as string | undefined,
      rejectAll: b.rejectAll === true,
      retire: b.retire === true,
      acceptPublished: b.acceptPublished === true,
    });
    if (r === "not_found") return json({ error: "not_found" }, 404);
    if (r === "bad_answer") return json({ error: "bad_answer", message: "That line is no longer open for review." }, 400);
    if (r === "duplicate") return json({ error: "duplicate", message: "That line already belongs to another saying." }, 409);
    return json({ ok: true, waiting: r === "waiting", required: REQUIRED_REVIEWERS });
  }
  if (pathname === "/review/api/proverbs/pair" && req.method === "POST") {
    const d = readProverbDecision(b);
    if (d === null) return json({ error: "bad_request" }, 400);
    if (await ownSaying(env, me, b.id as number)) return OWN();
    const r = await decideProverbPair(env, email, b.id as number, d.accept, d.opts);
    if (r === "not_found") return json({ error: "not_found" }, 404);
    if (r === "duplicate") return json({ error: "duplicate", message: "That line already belongs to another saying." }, 409);
    return json({ ok: true, waiting: r === "waiting", required: REQUIRED_REVIEWERS });
  }
  if (pathname === "/review/api/decide" && req.method === "POST") {
    if (!isId(b.sentenceId) || !["accept", "reject", "retire", "variant"].includes(b.decision as string) || !isIdList(b.answerIds) || (b.alsoCorrect !== undefined && !isIdList(b.alsoCorrect)) || (b.decision === "accept" && !isId(b.answerId))) return json({ error: "bad_request" }, 400);
    if (b.style_rule_id !== undefined && b.style_rule_id !== null && (!isId(b.style_rule_id) || !(await env.DB.prepare("SELECT 1 AS ok FROM style_rules WHERE id = ?1 AND status = 'approved'").bind(b.style_rule_id).first()))) return json({ error: "bad_request", message: "Unknown writing rule." }, 400);
    if (!me.owner) {
      const own = await env.DB.prepare(`SELECT 1 AS ok FROM sentences s WHERE s.id = ?2${NOT_OWN_SENTENCE.replace(" AND NOT EXISTS", " AND EXISTS")}`)
        .bind(me.now, b.sentenceId, me.email, me.name, me.owner).first();
      if (own) return OWN();
    }
    const result = await decide(env.DB, email, deps.now(), b as unknown as Decision);
    if (result === "no_lock") return json({ error: "lock_lost" }, 409);
    if (result === "bad_answer") return json({ error: "bad_answer" }, 400);
    return json({ ok: true, reviewId: result });
  }
  if (pathname === "/review/api/undo" && req.method === "POST") {
    if (!isId(b.reviewId)) return json({ error: "bad_request" }, 400);
    const result = await undo(env.DB, b.reviewId as number, email, isOwner(env, email));
    if (result === "ok") return json({ ok: true });
    return json({ error: result, reason: result }, result === "missing" ? 404 : result === "not_yours" ? 403 : 409);
  }
  if (pathname === "/review/api/me" && req.method === "GET") {
    // The newest review by this person that is still undoable; null when none is.
    const last = await env.DB.prepare(
      `SELECT id FROM reviews WHERE reviewer_email = ?1 AND undone_at IS NULL
         AND id > (SELECT COALESCE(MAX(last_review_id), 0) FROM exports) ORDER BY id DESC LIMIT 1`).bind(email).first<{ id: number }>();
    return json({ name: await reviewerName(env, email), owner: isOwner(env, email), lastReviewId: last?.id ?? null });
  }
  if (pathname === "/review/api/link-phone" && req.method === "POST") {
    if (!isPhoneId(b.phoneId)) return json({ error: "bad_request" }, 400);
    const phone = b.phoneId.toLowerCase();
    // A phone already linked to someone else stays theirs; only the owner may move it.
    const held = await env.DB.prepare("SELECT reviewer_email FROM reviewer_phones WHERE phone_id = ?1").bind(phone).first<{ reviewer_email: string }>();
    if (held && held.reviewer_email.toLowerCase() !== email.toLowerCase() && !isOwner(env, email)) return json({ error: "phone_taken", message: "That phone is already linked to another reviewer." }, 409);
    await env.DB.prepare("INSERT INTO reviewer_phones (phone_id, reviewer_email) VALUES (?1, ?2) ON CONFLICT (phone_id) DO UPDATE SET reviewer_email = excluded.reviewer_email")
      .bind(phone, email).run();
    return json({ ok: true });
  }
  if (pathname === "/review/api/health" && req.method === "GET") {
    if (!isOwner(env, email)) return json({ error: "owner_only" }, 403);
    return json({ failing: (await failingJobs(env.DB)).map((f) => ({ job: f.job, lastAt: f.lastAt, detail: f.lastDetail })) });
  }
  if (pathname === "/review/api/errors" && req.method === "GET") {
    if (!isOwner(env, email)) return json({ error: "owner_only" }, 403);
    return json({ errors: await recentErrors(env) });
  }
  // The Visitors dashboard (visitors.ts): owner only, because it shows individual visit paths.
  if (pathname === "/review/api/visitors" || pathname.startsWith("/review/api/visitors/")) {
    if (!isOwner(env, email.toLowerCase())) return json({ error: "owner_only" }, 403);
    const r = await handleVisitorsApi(env, req, pathname.slice("/review/api/visitors".length), deps.now());
    if (r) return r;
  }
  return json({ error: "not_found" }, 404);
}
