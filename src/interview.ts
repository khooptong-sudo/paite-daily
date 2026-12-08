import { esc } from "./contributors";
import { dtop } from "./dtop";
import { FOOTER } from "./footer";

// Interview your grandparent (plans/049-grandparent-kit.md). A friendly front door to /record/. All Paite on the page
// (questions, consent words) is loaded in the browser from /record/prompts.js, so it always matches the recorder. Nothing here is AI.

const SITE = "https://paite.lamkalabs.com";
const TITLE = "Interview your grandparent", LEAD = "Record a grandparent or elder telling their story in Paite. It takes about half an hour, and your family keeps the recording.";

export function renderInterview(): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${TITLE} · Paite Daily</title>
<meta name="theme-color" content="#f5f1e8">
<meta name="description" content="${esc(LEAD)}">
<link rel="canonical" href="${SITE}/interview">
<meta property="og:site_name" content="Paite Daily">
<meta property="og:type" content="website">
<meta property="og:url" content="${SITE}/interview">
<meta property="og:title" content="${TITLE} · Paite Daily">
<meta property="og:description" content="${esc(LEAD)}">
<meta property="og:image" content="${SITE}/og.png?v=4">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
<link rel="icon" href="/favicon.ico" sizes="32x32">
<link rel="icon" href="/icons/emblem-small.svg" type="image/svg+xml">
<script>document.documentElement.className="js"</script>
<link rel="preload" href="/fonts/youngserif-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/instrumentserif-italic-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/inter-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/fonts.css">
<link rel="stylesheet" href="/style.css">
<link rel="stylesheet" href="/desktop.css" media="(min-width: 1024px)">
<script src="/theme.js"></script>
<link rel="stylesheet" href="/contributors.css">
<link rel="stylesheet" href="/daily.css">
<link rel="stylesheet" href="/interview.css">
</head>
<body class="cp blue">
${dtop("interview")}
<header class="hero"><div class="hero-nav"><a class="back" href="/learn"><span aria-hidden="true">&larr;</span> Learn</a></div><h1>${TITLE}</h1><p>${esc(LEAD)}</p></header>
<main class="gl">
<div class="dy-wrap iv">
<section class="dy" aria-labelledby="iv-need-h"><h2 class="dy-l" id="iv-need-h">What you need</h2>
<ul class="iv-list"><li>A phone</li><li>A quiet room</li><li>20 to 40 minutes</li><li>An account on Paite Daily</li></ul>
<div id="iv-account"></div></section>
<section class="dy" aria-labelledby="iv-before-h"><h2 class="dy-l" id="iv-before-h">Before you start</h2>
<ul class="iv-list"><li>Ask the elder kindly if they would like to be recorded.</li><li>Explain where the recording goes. At the start you read them three choices and they pick one:</li></ul>
<div id="iv-choices"></div>
<p class="iv-note">They can say no, or stop at any time.</p></section>
<section class="dy" aria-labelledby="iv-q-h"><h2 class="dy-l" id="iv-q-h">The questions</h2>
<ol class="iv-q" id="iv-q"></ol>
<p class="iv-fail" id="iv-fail" hidden>The questions could not load. <a href="/record/">Open the recorder</a> to see them.</p>
<p class="iv-note">You do not have to ask all ten. Follow the story.</p></section>
<section class="dy iv-tips" aria-labelledby="iv-tips-h"><h2 class="dy-l" id="iv-tips-h">Recording tips</h2>
<ul class="iv-list"><li>Sit close. Put the phone on a table, not in your hand.</li><li>Switch the phone to airplane mode or do not disturb.</li><li>Turn off the TV and any fan.</li><li>Let them finish. Do not talk over them.</li><li>Ask "Can you tell me more?"</li><li>Short pauses are fine.</li><li>If they get tired, record in parts. The recorder lets you carry on.</li></ul></section>
<section class="dy" aria-labelledby="iv-back-h"><h2 class="dy-l" id="iv-back-h">Get your recording back</h2>
<p>After you send it, your recordings are on your <a href="/write/">Writer page</a> under Oral Recordings. You can listen to them there at any time. Accepted open and wiki recordings also get a public page.</p></section>
<p class="iv-btns"><a class="iv-go" href="/record/">Start recording</a><button type="button" class="iv-print" id="iv-print">Print this sheet</button></p>
<p class="iv-sheet">Name of the elder ________________________ &nbsp; Village ________________ &nbsp; Date ____________</p>
<noscript><p class="iv-note">The questions need JavaScript. <a href="/record/">Open the recorder</a> to see them.</p></noscript>
</div>
${FOOTER}
</main>
<script type="module" src="/interview.js"></script>
<script src="/back.js"></script>
<script src="/pwa.js"></script>
<script src="/track.js"></script>
</body></html>`;
}
