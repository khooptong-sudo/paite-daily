import { activeReviewers } from "./access";
import { FOOTER } from "./footer";
import { getGoal } from "./goal";
import type { Env } from "./types";
import { dtop } from "./dtop";

type Row = { name: string; n: number; sentences?: number; words?: number; badge: Badge; reviewer?: boolean };
export type Badge = null | 10 | 50 | 100 | 500;
export type Contributors = {
  goal: { verified: number; goal: number };
  contributors: { name: string; sentences: number; words: number; sentencesWeek: number; wordsWeek: number; verified: number; weekly: number; badge: Badge; reviewer: boolean }[];
  reviewers: { name: string; decisions: number; weekly: number }[];
  thisWeek: { contributors: Row[]; reviewers: Row[] };
  allTime: { contributors: Row[]; reviewers: Row[] };
};

export const badgeFor = (verified: number): Badge => ([500, 100, 50, 10] as const).find((t) => verified >= t) ?? null;

const byCountThenName = <T extends { name: string }>(key: (x: T) => number) => (a: T, b: T) => key(b) - key(a) || a.name.localeCompare(b.name);

export async function getContributors(env: Env): Promise<Contributors> {
  // The badge is for current, listed reviewers only: not removed, and named in the table or the secret.
  const current = (await activeReviewers(env)).filter((r) => r.listed).map((r) => r.email);
  const c = await env.DB.prepare(
    `SELECT * FROM (
       SELECT t.sentences, t.words, t.sentencesWeek, t.wordsWeek,
         EXISTS (SELECT 1 FROM reviewer_phones r WHERE r.phone_id = t.phone_id AND lower(r.reviewer_email) IN (SELECT value FROM json_each(?1))) AS reviewer,
         COALESCE(
           (SELECT b.contributor_name FROM answers b WHERE b.phone_id = t.phone_id AND b.status IN ('accepted', 'also_correct') AND TRIM(COALESCE(b.contributor_name, '')) <> '' ORDER BY b.id DESC LIMIT 1),
           (SELECT w2.contributor_name FROM word_submissions w2 WHERE w2.phone_id = t.phone_id AND w2.status = 'approved' AND TRIM(COALESCE(w2.contributor_name, '')) <> '' ORDER BY w2.id DESC LIMIT 1)
         ) AS name
       FROM (
         -- an accepted sentence, and an accepted word, count the same way
         SELECT phone_id, SUM(s_ok) AS sentences, SUM(s_week) AS sentencesWeek, SUM(w_ok) AS words, SUM(w_week) AS wordsWeek FROM (
           SELECT a.phone_id, 1 AS s_ok,
             EXISTS (SELECT 1 FROM reviews r WHERE r.decision = 'accept' AND r.undone_at IS NULL AND r.created_at >= datetime('now', '-7 days')
               AND a.id IN (SELECT value FROM json_each(COALESCE(r.answer_ids, '[]')))) AS s_week,
             0 AS w_ok, 0 AS w_week
           FROM answers a WHERE a.status IN ('accepted', 'also_correct')
           UNION ALL
           SELECT w.phone_id, 0, 0, 1, COALESCE(w.decided_at >= datetime('now', '-7 days'), 0)
           FROM word_submissions w WHERE w.status = 'approved'
         ) GROUP BY phone_id
       ) t
     ) WHERE name IS NOT NULL`,
  ).bind(JSON.stringify(current)).all<{ name: string; sentences: number; words: number; sentencesWeek: number; wordsWeek: number; reviewer: number }>();
  const counts = await env.DB.prepare("SELECT lower(reviewer_email) AS email, COUNT(*) AS n, SUM(created_at >= datetime('now', '-7 days')) AS w FROM reviews WHERE undone_at IS NULL AND NOT (decision = 'variant' AND accepted_answer_id IS NOT NULL) GROUP BY 1")
    .all<{ email: string; n: number; w: number }>();
  const done = new Map(counts.results.map((r) => [r.email, r]));
  // One person often uses several phones or browsers, each its own phone id. Rows with the
  // same name (ignoring case and extra spaces) are one contributor: counts add up, and the
  // name is shown as written on the busiest phone.
  // Different spellings the owner has confirmed are one person, all lower case.
  const SAME: Record<string, string> = { "george thangmuansang tonsing": "george thangmuansang" };
  type R = (typeof c.results)[number];
  const people = new Map<string, R & { top: number }>();
  for (const r of c.results) {
    const plain = r.name.trim().replace(/\s+/g, " ").toLowerCase(), key = SAME[plain] ?? plain, size = (r.sentences ?? 0) + (r.words ?? 0);
    const p = people.get(key);
    if (!p) { people.set(key, { ...r, name: r.name.trim().replace(/\s+/g, " "), top: size }); continue; }
    p.sentences = (p.sentences ?? 0) + (r.sentences ?? 0); p.words = (p.words ?? 0) + (r.words ?? 0);
    p.sentencesWeek = (p.sentencesWeek ?? 0) + (r.sentencesWeek ?? 0); p.wordsWeek = (p.wordsWeek ?? 0) + (r.wordsWeek ?? 0);
    p.reviewer = p.reviewer || r.reviewer ? 1 : 0;
    if (size > p.top) { p.top = size; p.name = r.name.trim().replace(/\s+/g, " "); }
  }
  const contributors = [...people.values()].map((r) => ({
    name: r.name,
    sentences: r.sentences ?? 0,
    words: r.words ?? 0,
    sentencesWeek: r.sentencesWeek ?? 0,
    wordsWeek: r.wordsWeek ?? 0,
    verified: (r.sentences ?? 0) + (r.words ?? 0),
    weekly: (r.sentencesWeek ?? 0) + (r.wordsWeek ?? 0),
    badge: badgeFor((r.sentences ?? 0) + (r.words ?? 0)),
    reviewer: r.reviewer === 1,
  })).sort(byCountThenName((x) => x.verified));
  const merged = new Map<string, { name: string; decisions: number; weekly: number }>();
  for (const { email, name } of (await activeReviewers(env)).filter((r) => r.listed)) {
    const d = done.get(email.toLowerCase()), m = merged.get(name) ?? { name, decisions: 0, weekly: 0 };
    m.decisions += d?.n ?? 0; m.weekly += d?.w ?? 0; merged.set(name, m);
  }
  const reviewers = [...merged.values()].sort(byCountThenName((x) => x.decisions));
  const rank = (xs: Row[], keepZero = false) => xs.filter((x) => keepZero || x.n > 0).sort(byCountThenName((x) => x.n));
  // n ranks the phone (sentences plus words); the row shows the two counts apart.
  const cr = (
    n: (x: (typeof contributors)[number]) => number,
    s: (x: (typeof contributors)[number]) => number,
    w: (x: (typeof contributors)[number]) => number,
  ) => rank(contributors.map((x) => ({ name: x.name, n: n(x), sentences: s(x), words: w(x), badge: x.badge, reviewer: x.reviewer })));
  const rr = (n: (x: (typeof reviewers)[number]) => number, keepZero = false) => rank(reviewers.map((x) => ({ name: x.name, n: n(x), badge: null })), keepZero);
  return {
    goal: await getGoal(env),
    contributors,
    reviewers,
    thisWeek: { contributors: cr((x) => x.weekly, (x) => x.sentencesWeek, (x) => x.wordsWeek), reviewers: rr((x) => x.weekly) },
    allTime: { contributors: cr((x) => x.verified, (x) => x.sentences, (x) => x.words), reviewers: rr((x) => x.decisions, true) },
  };
}

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const mdEsc = (s: string) => s.replace(/[\\`*_{}\[\]()#+\-.!|<>~&]/g, "\\$&").replace(/\s+/g, " ");

const SEAL = '<svg class="seal-mark" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l2.6 2.2 3.4-.2 1 3.3 2.9 1.8-1.1 3.2 1.1 3.2-2.9 1.8-1 3.3-3.4-.2L12 22l-2.6-2.2-3.4.2-1-3.3-2.9-1.8 1.1-3.2L2.1 9l2.9-1.8 1-3.3 3.4.2z"/><path d="M8 12.2l2.7 2.7L16 9.6"/></svg>';
const JS = `(function(){var S=window.STRINGS||{};
document.querySelectorAll("[data-s]").forEach(function(e){var s=S[e.dataset.s];if(s&&s.pai)e.innerHTML=s.pai+"<small> "+s.en+"</small>";});
var iv=S.inviteText,inv=document.getElementById("invite");if(iv&&inv)inv.href="https://wa.me/?text="+encodeURIComponent((iv.pai?iv.pai+" ":"")+iv.en+" https://paite.lamkalabs.com/?via=wa");
var m=document.querySelector("main"),v=m.querySelectorAll("[data-view]"),b=m.querySelectorAll(".seg button");
function show(k){v.forEach(function(x){x.classList.toggle("on",x.dataset.view===k)});b.forEach(function(x){x.setAttribute("aria-pressed",x.dataset.v===k)})}
b.forEach(function(x){x.addEventListener("click",function(){show(x.dataset.v)})});show(m.dataset.start);
var ready=new Promise(function(r){window.onTurnstileLoad=r}),wid=null,w=null;
function token(){return new Promise(function(res,rej){var t=setTimeout(function(){rej(new Error("t"))},15000);var me=w={resolve:function(v){clearTimeout(t);res(v)},reject:function(e){clearTimeout(t);rej(e)}};
ready.then(function(){if(wid===null)wid=window.turnstile.render("#turnstile",{sitekey:document.body.dataset.sitekey,appearance:"interaction-only",callback:function(v){w&&w.resolve(v)},"error-callback":function(){w&&w.reject(new Error("t"))}});else window.turnstile.reset(wid)})})}
var af=document.getElementById("apply");
if(af)af.addEventListener("submit",async function(e){e.preventDefault();var st=document.getElementById("apply-status"),btn=af.querySelector("button");
function say(k,d){st.textContent=(S[k]&&(S[k].pai?S[k].pai+" ":"")+S[k].en)||d}
if(!af.name.value.trim()||!af.email.checkValidity()){say("applyInvalid","Please enter your name and a valid email.");return}
btn.disabled=true;try{var r=await fetch("/api/apply",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:af.name.value,email:af.email.value,note:af.note.value,turnstileToken:await token()})});
if(r.ok){say("applyThanks","Thanks. The owner will review your request.");af.reset()}else if(r.status===429)say("tooFast","Slow down a little, then try again.");else if(r.status===400)say("applyInvalid","Please enter your name and a valid email.");else say("applyFailed","Could not send. Try again later.")}
catch(x){say("applyFailed","Could not send. Try again later.")}btn.disabled=false});
function up(e){var n=+e.dataset.n,t=null;function f(T){t=t||T;var p=Math.min((T-t)/700,1);e.textContent=Math.round(n*(1-Math.pow(1-p,3)));if(p<1)requestAnimationFrame(f)}requestAnimationFrame(f)}
if(!matchMedia("(prefers-reduced-motion: reduce)").matches&&"IntersectionObserver"in window){var io=new IntersectionObserver(function(es){es.forEach(function(x){if(x.isIntersecting){io.unobserve(x.target);up(x.target)}})});document.querySelectorAll("b[data-n]").forEach(function(e){io.observe(e)})}
})();`;

const INVITE_EN = "Help write Paite into the future. One sentence a day:";
// Flip to true to show the "Become a reviewer" invitation again.
const APPLY_OPEN = false;
// The Name Wall: everyone who has ever given Paite here (a verified sentence or word) and every
// listed reviewer, A to Z, shown on both tabs so even a quiet week shows who made the site.
// Names typed all in capitals or all in lower case are shown in title case. To keep a name off
// the wall (it stays on the leaderboard), add it here in lower case.
const HIDE_FROM_WALL = new Set<string>([]);
const tidyName = (s: string) => (s === s.toUpperCase() || s === s.toLowerCase())
  ? s.toLowerCase().replace(/(^|[\s.'-])(\p{L})/gu, (_m, a: string, b: string) => a + b.toUpperCase())
  : s;
export function wallNames(d: Pick<Contributors, "contributors" | "reviewers">): string[] {
  const seen = new Map<string, string>();
  for (const n of [...d.contributors.map((c) => c.name), ...d.reviewers.map((r) => r.name)]) {
    const key = n.trim().replace(/\s+/g, " ").toLowerCase();
    if (!key || HIDE_FROM_WALL.has(key) || seen.has(key)) continue;
    seen.set(key, tidyName(n.trim().replace(/\s+/g, " ")));
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
}

// The ranking shows this many places; everyone below folds into one compact box.
const TOP = 10;
const goalBar = (g: { verified: number; goal: number }) =>
  `<div class="goal kp-goal"><div class="kp-head"><div class="kp-n"><b>${g.verified}</b><span> / ${g.goal}</span> <span class="kp-unit" data-s="goalLine">Verified Sentences</span></div><div class="kp-name"><b>BA / Siamsin Puan</b><i>The shawl we weave together</i></div></div><div class="kp-wrap"><canvas class="kp" aria-hidden="true"></canvas><span class="kp-tip" hidden></span></div><div class="goal-bar" role="progressbar" aria-label="Verified sentences toward the goal" aria-valuemin="0" aria-valuemax="${g.goal}" aria-valuenow="${g.verified}"><i style="width:${Math.min(100, Math.round((g.verified / g.goal) * 100))}%"></i></div><p class="kp-note">Every thread is one verified sentence, given by one person and checked by another.</p></div><script src="/shawl.js" defer></script>`;

export function renderPage(d: Contributors, css = '<link rel="stylesheet" href="/contributors.css">', siteKey = ""): string {
  const names = wallNames(d);
  const count = (n: number, key: string, en: string) => `<span class="c"><b data-n="${n}">${n}</b><span class="u" data-s="${key}">${en}</span></span>`;
  const pills = (x: Row) => `${x.badge ? `<span class="badge t${x.badge}">${x.badge}+</span>` : ""}${x.reviewer ? '<span class="badge seal" data-s="reviewerBadge">Reviewer</span>' : ""}`;
  const contributors = (xs: Row[], empty: string) => {
    if (!xs.length) return `<p class="empty" data-s="${empty}">${empty === "emptyWeek" ? "No one yet this week. Be the first!" : "No one yet. Be the first!"}</p>`
      + (empty === "emptyWeek" && names.length ? `<p class="to-wall"><a href="#wall">Here is everyone who got us here <span aria-hidden="true">&darr;</span></a></p>` : "");
    // A phone counts once for the sentences a reviewer accepted and once for the words.
    const cnt = (x: Row) => `${x.sentences ? count(x.sentences, "sentences", "sentences") : ""}${x.words ? count(x.words, "words", "words") : ""}`;
    const podium = xs.slice(0, 3).map((x, i) => `<li class="p p${i + 1}" style="--i:${i}"><span class="ring"><b class="rk">${i + 1}</b></span><span class="nm">${esc(x.name)}</span><span class="bg">${pills(x)}</span>${cnt(x)}</li>`).join("");
    const rest = xs.slice(3, TOP).map((x, i) => `<li style="--i:${i + 3}"><span class="rk">${i + 4}</span><span class="nm">${esc(x.name)}<span class="bg">${pills(x)}</span></span>${cnt(x)}</li>`).join("");
    // Past the top ten: one box, names and scores only, folded until asked for.
    const more = xs.slice(TOP);
    const folded = more.length
      ? `<details class="more"><summary><span data-s="moreContributors">More Contributors</span><span class="cnt">${more.length}</span></summary><ol class="pack">${more.map((x, i) => `<li><span class="rk">${i + TOP + 1}</span><span class="nm">${esc(x.name)}</span><span class="sc">${x.n}</span></li>`).join("")}</ol></details>`
      : "";
    return `<ol class="podium">${podium}</ol>${rest ? `<ol class="rows" start="4">${rest}</ol>` : ""}${folded}`;
  };
  const reviewers = (xs: Row[]) => xs.length
    ? `<h3 data-s="reviewers">Reviewers</h3><ol class="rows">${xs.map((x, i) => `<li style="--i:${i}">${SEAL}<span class="nm">${esc(x.name)}</span>${count(x.n, "reviewed", "reviewed")}</li>`).join("")}</ol>`
    : "";
  const view = (k: "thisWeek" | "allTime") => `<section class="view" data-view="${k}" aria-labelledby="h-${k}"><h2 id="h-${k}" data-s="${k}">${k === "thisWeek" ? "This Week" : "All Time"}</h2>${contributors(d[k].contributors, k === "thisWeek" ? "emptyWeek" : "emptyAll")}${reviewers(d[k].reviewers)}</section>`;
  const wall = names.length
    ? `<section class="wall-sec" id="wall" aria-labelledby="h-wall"><p class="wk">Kipahthu Aw &middot; With Thanks</p><h2 id="h-wall">The People Who Wove This</h2><p class="ws"><b>${names.length}</b> ${names.length === 1 ? "person has" : "people have"} given their Paite to this site. Every name, A&nbsp;to&nbsp;Z.</p><p class="wall">${names.map((n) => `<span>${esc(n)}</span>`).join(" ")}</p></section>`
    : "";
  const start = d.thisWeek.contributors.length + d.thisWeek.reviewers.length ? "thisWeek" : "allTime";
  // Kept whole so the invitation can come back with one flag, but not shown for now.
  const applyCard = `<section class="card apply" aria-labelledby="h-apply"><h2 id="h-apply" data-s="applyTitle">Become a Reviewer</h2><p data-s="applyNote">Reviewers check translations. Tell us who you are.</p>
<form id="apply" novalidate>
<label><span data-s="applyName">Your name</span><input name="name" required maxlength="80" autocomplete="name"></label>
<label><span data-s="applyEmail">Your email</span><input name="email" type="email" required maxlength="120" autocomplete="email"></label>
<label><span data-s="applyNoteLabel">Note (optional)</span><textarea name="note" maxlength="300" rows="3"></textarea></label>
<button type="submit" class="cta" data-s="applySend">Send request</button>
<p id="apply-status" role="status" aria-live="polite"></p>
<div id="turnstile"></div>
</form></section>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Panlate - Contributors</title>
<meta name="theme-color" content="#f5f1e8">
<link rel="canonical" href="https://paite.lamkalabs.com/contributors">
<meta property="og:site_name" content="Paite Daily">
<meta property="og:type" content="website">
<meta property="og:locale" content="en_IN">
<meta property="og:url" content="https://paite.lamkalabs.com/contributors">
<meta property="og:title" content="Contributors of Paite Daily">
<meta property="og:description" content="The people writing Paite into the future. See this week's contributors and reviewers, and add a sentence.">
<meta property="og:image" content="https://paite.lamkalabs.com/og.png?v=2">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="Paite Daily: a Paite–English corpus, verified by native speakers.">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="Contributors of Paite Daily">
<meta name="twitter:description" content="The people writing Paite into the future. See this week's contributors and reviewers, and add a sentence.">
<meta name="twitter:image" content="https://paite.lamkalabs.com/og.png?v=2">
<meta name="twitter:image:alt" content="Paite Daily: a Paite–English corpus, verified by native speakers.">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
<link rel="icon" href="/favicon.ico" sizes="32x32">
<link rel="icon" href="/icons/emblem-small.svg" type="image/svg+xml">
<link rel="icon" href="/icons/icon-192.png" sizes="192x192">
<script>document.documentElement.className="js"</script>
<link rel="preload" href="/fonts/youngserif-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/instrumentserif-italic-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/inter-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/fonts.css">
<link rel="stylesheet" href="/style.css">
<link rel="stylesheet" href="/desktop.css" media="(min-width: 1024px)">
<script src="/theme.js"></script>
${css}</head>
<body class="cp blue panlate" data-sitekey="${esc(siteKey)}">
${dtop("")}
<header class="hero"><div class="hero-nav"><a class="back" href="/" data-back><span aria-hidden="true">&larr;</span> Back</a></div><h1 data-s="contributorsTitle">Contributors</h1><p data-s="heroLine">The people writing Paite into the future.</p></header>
${goalBar(d.goal)}
<main data-start="${start}">
<div class="seg" role="group" aria-label="Period"><button type="button" data-v="thisWeek" aria-pressed="false" data-s="thisWeek">This Week</button><button type="button" data-v="allTime" aria-pressed="false" data-s="allTime">All Time</button></div>
${view("thisWeek")}
${view("allTime")}
${wall}
<a class="cta" href="/"><span>Paite Daily<small data-s="addSentence">Add a Sentence</small></span><span class="go" aria-hidden="true">&rarr;</span></a>
<a class="cta glass-btn" href="/glossary"><span data-s="glossaryTitle">Paite Word List</span><span class="go" aria-hidden="true">&rarr;</span></a>
<a class="cta glass-btn" id="invite" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(INVITE_EN + " https://paite.lamkalabs.com/?via=wa")}"><span data-s="invite">Send to a friend</span><span class="go" aria-hidden="true">&rarr;</span></a>
<a class="pan" href="/paite-daily.apk" download>
<span><b data-s="getApp">Get the Android app</b><small data-s="getAppNote">Download the APK file.</small></span>
<span class="go" aria-hidden="true">&darr;</span>
</a>
<button type="button" class="pan" id="install-app" hidden>
<span><b data-s="installApp">Install on this device</b><small data-s="installAppNote">Add Paite Daily to your home screen. No download.</small></span>
<span class="go" aria-hidden="true">&darr;</span>
</button>
${APPLY_OPEN ? applyCard : ""}
${FOOTER}
</main>
${APPLY_OPEN ? `<script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=onTurnstileLoad" defer></script>` : ""}
<script src="/strings.js"></script>
<script src="/back.js"></script>
<script src="/podium-share.js"></script>
<script src="/sparkle.js" defer></script>
<script src="/pwa.js"></script>
<script src="/track.js"></script>
<script>${JS}</script>
</body></html>`;
}

export function renderMarkdown(d: Contributors): string {
  const rows = (xs: { name: string; n: number }[]) => xs.map((x) => `- ${mdEsc(x.name)}: ${x.n}`).join("\n") || "_None yet._";
  return `# Paite contributors\n\n## Contributors (verified sentences)\n\n${rows(d.contributors.map((c) => ({ name: c.name + (c.badge ? ` [${c.badge}]` : "") + (c.reviewer ? " (reviewer)" : ""), n: c.verified })))}\n\n## Reviewers (decisions)\n\n${rows(d.reviewers.map((r) => ({ name: r.name, n: r.decisions })))}\n`;
}
