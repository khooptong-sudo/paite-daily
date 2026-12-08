// Interview your grandparent (/interview). The Paite comes only from /record/prompts.js; text goes in through textContent.
import { PROMPTS, CHOICES } from "/record/prompts.js";
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text, lang) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; if (lang) e.lang = lang; return e; };
const pair = (it, tag) => { const w = el(tag); w.append(el("p", "iv-pck", it.pck, "pck"), el("p", "iv-en", it.en)); return w; };

$("iv-print").addEventListener("click", () => window.print());
$("iv-q").append(...PROMPTS.map((p) => pair(p, "li")));
$("iv-choices").append(...CHOICES.map((c) => { const d = pair(c, "div"); d.className = "iv-choice"; return d; }));

(window.pdAccountReady ? window.pdAccountReady.catch(() => null) : Promise.resolve(null)).then((me) => {
  if (me) return;
  const box = $("iv-account");
  if (window.pdSignInCard) window.pdSignInCard(box, "Sign in to record."); else { const a = el("a", "", "Sign in"); a.href = "/signin"; box.append(a); }
});
