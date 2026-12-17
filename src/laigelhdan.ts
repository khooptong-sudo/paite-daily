import { esc } from "./contributors";
import { dtop } from "./dtop";
import { FOOTER } from "./footer";
import { ldScript } from "./jsonld";
import type { Me } from "./own";
import { cleanText, isId } from "./text";
import { json, type Deps, type Env } from "./types";

// Laigelhdan (plans/060): the site's agreed writing rules. A rule is public only when a reviewer approved it AND marked the
// author's consent as given. Public reads come from one list cached 5 minutes per isolate; every write below clears it.

const SITE = "https://paite.lamkalabs.com";
const TTL = 5 * 60_000;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export type StyleExample = { right: string; wrong: string; note: string };
export type StyleRule = { slug: string; title: string; title_en: string; body: string; summary_en: string; author: string; source: string; source_date: string; examples: StyleExample[] };

let cache: { at: number; rules: StyleRule[] } | null = null;
/** Forget the cached public list (every write, and tests that write rows directly). */
export function forgetStyleCache(): void { cache = null; }

/** The public rules (approved with consent given), in order, with their examples. */
export async function publicRules(env: Env, now: number): Promise<StyleRule[]> {
  if (cache && now - cache.at < TTL) return cache.rules;
  const [rs, ex] = await env.DB.batch([
    env.DB.prepare(`SELECT id, slug, title, title_en, body, summary_en, author, source, source_date FROM style_rules WHERE status = 'approved' AND consent = 'given' ORDER BY ord, id`),
    env.DB.prepare(`SELECT e.rule_id AS rid, e."right" AS "right", e.wrong, e.note FROM style_examples e JOIN style_rules r ON r.id = e.rule_id WHERE r.status = 'approved' AND r.consent = 'given' ORDER BY e.ord, e.id`),
  ]);
  const by = new Map<number, StyleExample[]>();
  for (const e of ex.results as (StyleExample & { rid: number })[]) (by.get(e.rid) ?? by.set(e.rid, []).get(e.rid)!).push({ right: e.right, wrong: e.wrong, note: e.note });
  const rules = (rs.results as (StyleRule & { id: number })[]).map(({ id, ...r }) => ({ ...r, examples: by.get(id) ?? [] }));
  cache = { at: now, rules };
  return rules;
}

const norm = (s: string) => s.normalize("NFC").toLowerCase().replace(/’/g, "'");
const whole = (text: string, term: string) => !!term && new RegExp(`(^|[^\\p{L}\\p{N}'])${norm(term).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=$|[^\\p{L}\\p{N}'])`, "u").test(norm(text));

/** The public rules whose examples contain the word (or phrase) as a whole word, either spelling. */
export function rulesMentioning(rules: StyleRule[], word: string): StyleRule[] {
  return rules.filter((r) => r.examples.some((e) => whole(e.right, word) || whole(e.wrong, word)));
}

/** The example pairs that have a "wrong" spelling, with the rule they belong to. */
export function wrongToRight(rules: StyleRule[]): { wrong: string; right: string; slug: string; title: string }[] {
  return rules.flatMap((r) => r.examples.filter((e) => e.wrong).map((e) => ({ wrong: e.wrong, right: e.right, slug: r.slug, title: r.title })));
}

/** Hints for a text: each "wrong" spelling it contains as a whole word or phrase, with the right one and the rule. */
export function rulesMentioningWrong(rules: StyleRule[], text: string): { wrong: string; right: string; rule: { slug: string; title: string } }[] {
  const seen = new Set<string>();
  return wrongToRight(rules).filter((p) => whole(text, p.wrong) && !seen.has(norm(p.wrong) + "|" + p.slug) && seen.add(norm(p.wrong) + "|" + p.slug)).map((p) => ({ wrong: p.wrong, right: p.right, rule: { slug: p.slug, title: p.title } }));
}

/** The examples that have a not-right spelling: the pairs the quiz and the worksheet use. */
export const pairsOf = (r: StyleRule): StyleExample[] => r.examples.filter((e) => e.wrong);
/** Seeded, so a page always shows the same order: true when the not-right spelling is shown first. */
export function wrongFirst(slug: string, i: number): boolean {
  let h = 2166136261;
  for (const c of `${slug}:${i}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  h ^= h >>> 15; h = Math.imul(h, 2246822509); h ^= h >>> 13;
  return (h & 1) === 1;
}

/** Page paths of the public rules, for the sitemap. */
export async function stylePaths(env: Env, now: number): Promise<string[]> { return (await publicRules(env, now)).map((r) => `/laigelhdan/${r.slug}`); }

// ---------------------------------------------------------------------------------------------------- public

const html = (s: string, status = 200) => new Response(s, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": status === 200 ? "public, max-age=300" : "no-store" } });

export async function handleLaigelhdan(req: Request, env: Env, deps: Deps): Promise<Response | null> {
  const { pathname } = new URL(req.url);
  if (req.method !== "GET") return null;
  const rules = await publicRules(env, deps.now());
  if (pathname === "/laigelhdan") return html(renderIndex(rules));
  if (pathname === "/laigelhdan.json") { const r = json({ licence: "CC BY 4.0", rules }); r.headers.set("cache-control", "public, max-age=300"); return r; }
  const rule = rules.find((r) => `/laigelhdan/${r.slug}` === pathname);
  return rule ? html(renderRule(rule)) : html(shell("Not found · Paite Daily", "/laigelhdan", "", `<header class="hero"><div class="hero-nav"><a class="back" href="/laigelhdan">Laigelhdan</a></div><h1>Not found</h1></header><main class="gl">${FOOTER}</main>`), 404);
}

/** The author's words as paragraphs: *bold*, _italic_, blank line = new paragraph, single newline = line break. All escaped first. */
export function renderBody(text: string): string {
  return text.replace(/\r\n?/g, "\n").trim().split(/\n{2,}/).map((p) => "<p>" + esc(p).replace(/\*([^*\n]+)\*/g, "<strong>$1</strong>").replace(/(^|[^\p{L}\p{N}])_([^_\n]+)_(?![\p{L}\p{N}])/gu, "$1<em>$2</em>").replace(/\n/g, "<br>") + "</p>").join("");
}
const niceDate = (d: string) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d); return m && MONTHS[Number(m[2]) - 1] ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : d; };
const firstSentence = (s: string) => /^.*?[.!?](?=\s|$)/s.exec(s.trim())?.[0] ?? s.trim();

const CSS = `.lg{display:grid;gap:18px}.lg-list{list-style:none;margin:0;padding:0;display:grid;gap:14px}.lg-list li{display:grid;gap:2px;padding-top:14px;border-top:1px solid var(--line)}.lg-list li:first-child{border-top:0;padding-top:0}
.lg-list a{font:400 1.3rem/1.3 var(--display);color:var(--fg)}.lg-list small,.lg-meta,.lg-sum{color:var(--muted)}.lg-body p{margin:0 0 .8em}.lg-t{width:100%;border-collapse:collapse}.lg-t th,.lg-t td{text-align:left;vertical-align:top;padding:8px 10px 8px 0;border-top:1px solid var(--line)}.lg-t th{font-size:.8rem;color:var(--muted);font-weight:600;border-top:0}
.lg-q{display:grid;gap:6px;margin-top:12px}.lg-opts{display:flex;gap:8px;flex-wrap:wrap}.lg-opts button{min-height:48px;padding:8px 18px;font:400 1.2rem var(--display);color:var(--fg);background:var(--surface);border:1px solid var(--line);border-radius:14px;cursor:pointer}.lg-opts button[aria-pressed=true]{border-color:var(--fg)}.lg-a{margin:0}.lg-a:empty{display:none}`;

function shell(title: string, path: string, desc: string, inner: string, type = "website"): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)}</title>
<meta name="theme-color" content="#f5f1e8">
${desc ? `<meta name="description" content="${esc(desc)}">\n` : ""}<link rel="canonical" href="${SITE}${path}">
<meta property="og:site_name" content="Paite Daily">
<meta property="og:title" content="${esc(title)}">
${desc ? `<meta property="og:description" content="${esc(desc)}">
` : ""}<meta property="og:url" content="${SITE}${path}">
<meta property="og:type" content="${type}">
<meta name="twitter:card" content="summary_large_image">
<meta property="og:image" content="${SITE}/og.png?v=4">
<link rel="icon" href="/favicon.ico" sizes="32x32">
<link rel="icon" href="/icons/emblem-small.svg" type="image/svg+xml">
<link rel="preload" href="/fonts/youngserif-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/instrumentserif-italic-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/inter-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/fonts.css">
<link rel="stylesheet" href="/style.css">
<link rel="stylesheet" href="/desktop.css" media="(min-width: 1024px)">
<script src="/theme.js"></script>
<link rel="stylesheet" href="/contributors.css">
<style>${CSS}</style>
</head>
<body class="cp blue">
${dtop("")}
${inner}
<script src="/back.js"></script>
<script src="/track.js"></script>
</body></html>`;
}

function renderIndex(rules: StyleRule[]): string {
  const row = (r: StyleRule) => `<li><a href="/laigelhdan/${esc(r.slug)}" lang="pck">${esc(r.title)}</a>${r.title_en ? `<span>${esc(r.title_en)}</span>` : ""}${r.summary_en ? `<small>${esc(firstSentence(r.summary_en))}</small>` : ""}</li>`;
  const desc = "How we write Paite: rules agreed by Paite writers, checked by reviewers.";
  return shell("Laigelhdan · Paite Daily", "/laigelhdan", desc, `<header class="hero"><div class="hero-nav"><a class="back" href="/" data-back><span aria-hidden="true">&larr;</span> Back</a><a class="back" href="/rules">Spelling Danbu <span aria-hidden="true">&rarr;</span></a></div><h1>Laigelhdan</h1><p>${esc(desc)}</p></header>
<main class="gl"><div class="lg">${rules.length ? `<ul class="lg-list">${rules.map(row).join("")}</ul>` : '<p class="lg-meta">The first rules are on their way.</p>'}
<p class="lg-meta">Download as <a href="/laigelhdan.json">JSON</a>. Shared under CC BY 4.0.</p></div>
${FOOTER}</main>`);
}

function renderRule(r: StyleRule): string {
  const wrong = r.examples.some((e) => e.wrong);
  const table = r.examples.length
    ? `<table class="lg-t"><thead><tr><th scope="col">Right</th>${wrong ? '<th scope="col">Not right</th>' : ""}<th scope="col">Note</th></tr></thead><tbody>${r.examples.map((e) => `<tr><td lang="pck">${esc(e.right)}</td>${wrong ? `<td lang="pck">${e.wrong ? `<s>${esc(e.wrong)}</s>` : ""}</td>` : ""}<td>${esc(e.note)}</td></tr>`).join("")}</tbody></table>` : "";
  const pairs = pairsOf(r);
  const quiz = pairs.length >= 2 ? `<section class="lg-quiz" hidden><h2>Check yourself</h2><p class="lg-meta">Tap the spelling that is right.</p>${pairs.map((e, i) => `<div class="lg-q" data-right="${esc(e.right)}" data-note="${esc(e.note)}"><div class="lg-opts">${(wrongFirst(r.slug, i) ? [e.wrong, e.right] : [e.right, e.wrong]).map((t) => `<button type="button" lang="pck">${esc(t)}</button>`).join("")}</div><p class="lg-a" role="status"></p></div>`).join("")}</section>` : "";
  const credit = ["By " + r.author, r.source, r.source_date && niceDate(r.source_date)].filter(Boolean).map(esc).join(" · ");
  const ld = ldScript({ "@context": "https://schema.org", "@type": "LearningResource", name: r.title, inLanguage: "pck", author: { "@type": "Person", name: r.author }, license: "https://creativecommons.org/licenses/by/4.0/", url: `${SITE}/laigelhdan/${r.slug}` });
  return shell(`${r.title} · Laigelhdan · Paite Daily`, `/laigelhdan/${r.slug}`, r.summary_en ? firstSentence(r.summary_en) : "", `<header class="hero"><div class="hero-nav"><a class="back" href="/laigelhdan"><span aria-hidden="true">&larr;</span> Laigelhdan</a><a class="back" href="/rules">Spelling corrections made by reviewers <span aria-hidden="true">&rarr;</span></a></div><h1 lang="pck">${esc(r.title)}</h1>${r.title_en ? `<p>${esc(r.title_en)}</p>` : ""}</header>
<main class="gl"><article class="lg"><div class="lg-body" lang="pck">${renderBody(r.body)}</div>${table}
${r.summary_en ? `<section><h2>In English</h2><div class="lg-body">${renderBody(r.summary_en)}</div></section>` : ""}
${quiz}
<p class="lg-meta">${credit}<br>Shared under CC BY 4.0. <a href="/laigelhdan/${esc(r.slug)}/print">Print this rule</a></p></article>
${FOOTER}</main>${quiz ? '<script src="/laigelhdan.js?v=243"></script>' : ""}`, "article").replace("</head>", `${ld}\n</head>`);
}

// ---------------------------------------------------------------------------------------------------- review

const fail = (error: string, status = 400, message?: string) => json(message ? { error, message } : { error }, status);
type Row = { id: number; slug: string; title: string; title_en: string; body: string; summary_en: string; author: string; source: string; source_date: string; consent: string; consent_note: string; status: string; notes: string; ord: number; reviewed_at: number | null };
const WATCHED = ["body", "title", "summary_en", "author", "source", "source_date", "consent"] as const;
const TEXT = { title: 200, title_en: 200, author: 200, source: 200, consent_note: 500 } as const;
const LONG = { body: 20_000, summary_en: 5_000, notes: 5_000 } as const;

/** Verbatim text: line breaks stay, ends are trimmed, control characters are refused. Undefined = not allowed. */
function longText(v: unknown, max: number): string | undefined {
  if (typeof v !== "string" || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(v)) return undefined;
  const t = v.normalize("NFC").replace(/\r\n?/g, "\n").trim();
  return t.length <= max ? t : undefined;
}
const slugOf = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "") || "rule";
async function uniqueSlug(env: Env, base: string): Promise<string> {
  for (let n = 1; ; n++) {
    const s = n === 1 ? base : `${base}-${n}`;
    if (!(await env.DB.prepare("SELECT 1 AS x FROM style_rules WHERE slug = ?1").bind(s).first())) return s;
  }
}
const examplesOf = (v: unknown): StyleExample[] | undefined => {
  if (!Array.isArray(v) || v.length > 60) return undefined;
  const out: StyleExample[] = [];
  for (const e of v as Record<string, unknown>[]) {
    if (!e || typeof e !== "object") return undefined;
    const right = cleanText(e.right, 300), wrong = e.wrong ? cleanText(e.wrong, 300) : "", note = e.note ? cleanText(e.note, 500) : "";
    if (right === null || wrong === null || note === null) return undefined;
    out.push({ right, wrong, note });
  }
  return out;
};

/** The fields in the body that are present and valid, or an error message. */
function fieldsOf(b: Record<string, unknown>): Record<string, string | number> | string {
  const out: Record<string, string | number> = {};
  for (const [k, max] of Object.entries(TEXT)) if (k in b) { const t = typeof b[k] === "string" && !(b[k] as string).trim() ? "" : cleanText(b[k], max); if (t === null) return `Please check ${k}.`; out[k] = t; }
  for (const [k, max] of Object.entries(LONG)) if (k in b) { const t = longText(b[k], max); if (t === undefined) return `Please check ${k}.`; out[k] = t; }
  if ("source_date" in b) { if (b.source_date !== "" && !(typeof b.source_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(b.source_date))) return "Dates are written YYYY-MM-DD."; out.source_date = b.source_date as string; }
  if ("consent" in b) { if (!["pending", "given", "refused"].includes(b.consent as string)) return "Please check consent."; out.consent = b.consent as string; }
  if ("ord" in b) { if (typeof b.ord !== "number" || !Number.isInteger(b.ord) || Math.abs(b.ord) > 100_000) return "Please check ord."; out.ord = b.ord; }
  return out;
}

async function listAll(env: Env): Promise<Response> {
  const [rs, ex] = await env.DB.batch([env.DB.prepare("SELECT * FROM style_rules ORDER BY ord, id"), env.DB.prepare(`SELECT rule_id AS rid, "right", wrong, note FROM style_examples ORDER BY ord, id`)]);
  const by = new Map<number, StyleExample[]>();
  for (const e of ex.results as (StyleExample & { rid: number })[]) (by.get(e.rid) ?? by.set(e.rid, []).get(e.rid)!).push({ right: e.right, wrong: e.wrong, note: e.note });
  return json({ rules: (rs.results as Row[]).map((r) => ({ ...r, examples: by.get(r.id) ?? [] })) });
}

const consentOk = (r: Pick<Row, "consent" | "consent_note">) => r.consent === "given" && r.consent_note.trim() !== "";
const NEED_CONSENT = () => fail("consent_required", 400, "Mark the author's consent first");

/** /review/api/style... Null when the path is not a style path. Every route is for a signed-in reviewer (review.ts checked). */
export async function handleStyleReview(req: Request, pathname: string, b: Record<string, unknown>, env: Env, email: string, me: Me): Promise<Response | null> {
  if (pathname !== "/review/api/style" && !pathname.startsWith("/review/api/style/")) return null;
  const lower = email.toLowerCase(), now = me.now;
  if (pathname === "/review/api/style") {
    if (req.method === "GET") return listAll(env);
    if (req.method !== "POST") return fail("not_found", 404);
    const f = fieldsOf(b), ex = "examples" in b ? examplesOf(b.examples) : [];
    if (typeof f === "string") return fail("bad_request", 400, f);
    if (!ex) return fail("bad_request", 400, "Please check the examples.");
    if (!f.title || !f.body || !f.author) return fail("bad_request", 400, "Title, lesson and author are needed.");
    const slugIn = typeof b.slug === "string" ? slugOf(b.slug) : "";
    const slug = await uniqueSlug(env, b.slug ? slugIn : slugOf(String(f.title)));
    const row = await env.DB.prepare(`INSERT INTO style_rules (slug, title, title_en, body, summary_en, author, source, source_date, consent, consent_note, notes, ord, created_by, created_at, updated_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14) RETURNING id`)
      .bind(slug, f.title, f.title_en ?? "", f.body, f.summary_en ?? "", f.author, f.source ?? "", f.source_date ?? "", f.consent ?? "pending", f.consent_note ?? "", f.notes ?? "", f.ord ?? 0, lower, now).first<{ id: number }>();
    if (ex.length) await env.DB.batch(ex.map((e, i) => env.DB.prepare(`INSERT INTO style_examples (rule_id, "right", wrong, note, ord) VALUES (?1, ?2, ?3, ?4, ?5)`).bind(row!.id, e.right, e.wrong, e.note, i)));
    forgetStyleCache();
    return json({ ok: true, id: row!.id, slug });
  }

  const m = /^\/review\/api\/style\/(\d{1,10})(?:\/(approve|withdraw|restore|ask))?$/.exec(pathname);
  if (!m || req.method !== "POST") return fail("not_found", 404);
  const id = Number(m[1]), act = m[2];
  const old = await env.DB.prepare("SELECT * FROM style_rules WHERE id = ?1").bind(id).first<Row>();
  if (!old) return fail("not_found", 404);

  // Ask an Elder from an open question: the reviewer's own account asks, so the question enters already approved ('open').
  if (act === "ask") {
    const text = cleanText(b.text, 300);
    if (!text || text.length < 5) return fail("bad_request", 400, "Write the question first (at least 5 letters).");
    const w = await env.DB.prepare("SELECT id FROM writers WHERE email = ?1 AND deleted_at IS NULL").bind(lower).first<{ id: number }>();
    if (!w) return fail("no_account", 400, "Sign in to the site once with this email, then try again.");
    const q = await env.DB.prepare("INSERT INTO elder_questions (writer_id, text, status, review_note, reviewed_by, reviewed_at, created_at) VALUES (?1, ?2, 'open', 'From a Laigelhdan rule', ?3, ?4, ?4) RETURNING id").bind(w.id, text, lower, now).first<{ id: number }>();
    return json({ ok: true, id: q!.id });
  }
  if (act === "approve" || act === "restore") {
    if (old.status !== (act === "approve" ? "draft" : "withdrawn")) return fail("bad_status", 400, act === "approve" ? "Only a draft can be approved." : "Only a withdrawn rule can be restored.");
    if (!consentOk(old)) return NEED_CONSENT();
    await env.DB.prepare("UPDATE style_rules SET status = 'approved', reviewed_by = ?2, reviewed_at = ?3, updated_at = ?3 WHERE id = ?1").bind(id, lower, now).run();
    forgetStyleCache();
    return json({ ok: true });
  }
  if (act === "withdraw") {
    if (old.status !== "approved") return fail("bad_status", 400, "Only an approved rule can be withdrawn.");
    const reason = longText(b.reason ?? "", 500) ?? "";
    await env.DB.prepare("UPDATE style_rules SET status = 'withdrawn', notes = ?2, updated_at = ?3 WHERE id = ?1").bind(id, reason ? `${old.notes}${old.notes ? "\n" : ""}Withdrawn: ${reason}` : old.notes, now).run();
    forgetStyleCache();
    return json({ ok: true });
  }

  const f = fieldsOf(b), ex = "examples" in b ? examplesOf(b.examples) : null;
  if (typeof f === "string") return fail("bad_request", 400, f);
  if (ex === undefined) return fail("bad_request", 400, "Please check the examples.");
  for (const k of ["title", "body", "author"]) if (k in f && !f[k]) return fail("bad_request", 400, "Title, lesson and author are needed.");
  const keys = Object.keys(f), o = old as unknown as Record<string, string | number>;
  const stmts: D1PreparedStatement[] = [];
  if (old.reviewed_at !== null) for (const k of WATCHED) if (k in f && f[k] !== o[k]) stmts.push(env.DB.prepare("INSERT INTO style_rule_edits (rule_id, field, old, edited_by, edited_at) VALUES (?1, ?2, ?3, ?4, ?5)").bind(id, k, o[k], lower, now));
  const withdraw = f.consent === "refused" && old.status === "approved";
  if (keys.length || withdraw) stmts.push(env.DB.prepare(`UPDATE style_rules SET ${[...keys.map((k, i) => `${k} = ?${i + 3}`), ...(withdraw ? ["status = 'withdrawn'"] : []), "updated_at = ?2"].join(", ")} WHERE id = ?1`).bind(id, now, ...keys.map((k) => f[k])));
  if (ex) stmts.push(env.DB.prepare("DELETE FROM style_examples WHERE rule_id = ?1").bind(id), ...ex.map((e, i) => env.DB.prepare(`INSERT INTO style_examples (rule_id, "right", wrong, note, ord) VALUES (?1, ?2, ?3, ?4, ?5)`).bind(id, e.right, e.wrong, e.note, i)));
  if (stmts.length) await env.DB.batch(stmts);
  forgetStyleCache();
  return json({ ok: true });
}
