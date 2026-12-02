// Builds src/dictionary.json: the English–Paite dictionary searched from the Word of the Day panel
// (/api/dictionary, src/dictionary.ts). Source: the open dataset's copy of the "Paite English Dictionary"
// app, used with its author's permission.
//
//   node scripts/build-dictionary.mjs [path-to-paite_corpus]   (default ../paite_corpus)
//
// The app has two halves in one list. English headwords have a full part of speech ("noun"); Paite headwords
// have an abbreviated one ("n.", "adj.") and their fields are the other way round (the Paite word sits in
// "english", its English meaning in "paite"). Each entry is kept as [paite, english, type, head], head "p" for
// a Paite headword and "e" for an English one, sorted by headword, with exact repeats dropped.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2] || join(process.cwd(), "..", "paite_corpus");
const src = JSON.parse(readFileSync(join(root, "dictionary", "paite-english-dictionary.json"), "utf8"));
// The app's text carries some HTML entities (&rsquo;, &eacute;); they become plain characters here.
const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", ndash: "–", mdash: "—", eacute: "é", egrave: "è", agrave: "à", aacute: "á", ccedil: "ç", frac12: "½", nbsp: " ", hellip: "…" };
const unent = (s) => s.replace(/&(#\d+|#x[0-9a-f]+|[a-z]+\d*);/gi, (m, k) => (k[0] === "#" ? String.fromCodePoint(k[1].toLowerCase() === "x" ? parseInt(k.slice(2), 16) : Number(k.slice(1))) : ENT[k.toLowerCase()] ?? m));
const tidy = (s) => unent(String(s ?? "")).normalize("NFC").replace(/\s+/g, " ").trim();
/** A part of speech in full: the abbreviation at its end ("dau n.") read out, or the text without its full stop. */
const partOfSpeech = (t) => { const last = /([a-z]+\.)$/.exec(t.replace(/[`]/g, "")); return (last && ABBR[last[1]]) || t.replace(/[.\s,]+$/, "").replace(/^[,\s]+/, ""); };
var ABBR = { "n.": "noun", "v.": "verb", "adj.": "adjective", "adv.": "adverb", "ad.": "adverb", "pro.": "pronoun", "pron.": "pronoun", "prep.": "preposition", "pre.": "preposition", "perp.": "preposition", "prese.": "preposition", "conj.": "conjunction", "aux.": "auxiliary", "auxil.": "auxiliary", "interj.": "interjection", "intj.": "interjection", "int.": "interjection", "interrg.": "interrogative", "interg.": "interrogative", "lit.": "literary", "phrase.": "phrase", "suffix.": "suffix", "art.": "article" };
const seen = new Set(), entries = [];
for (const e of src.dictionary) {
  const type = tidy(e.type).toLowerCase().replace(/\s+\./g, ".");
  const paiteHead = /\.$/.test(type);
  const paite = tidy(paiteHead ? e.english : e.paite), english = tidy(paiteHead ? e.paite : e.english);
  if (!paite || !english) continue;
  const row = [paite, english.replace(/\.$/, ""), partOfSpeech(type), paiteHead ? "p" : "e"];
  const k = row.join("\u0000").toLowerCase();
  if (seen.has(k)) continue;
  seen.add(k);
  entries.push(row);
}
const head = (r) => (r[3] === "p" ? r[0] : r[1]);
entries.sort((a, b) => head(a).localeCompare(head(b), "en", { sensitivity: "base" }));
const out = { source: 'The "Paite English Dictionary" app, used with its author\'s permission.', entries };
writeFileSync(join(process.cwd(), "src", "dictionary.json"), JSON.stringify(out));
console.log(`src/dictionary.json: ${entries.length} entries`);
