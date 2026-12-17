import { esc } from "./contributors";
import { pairsOf, publicRules, renderBody, wrongFirst } from "./laigelhdan";
import { head, shell, sheet, sub } from "./teach";
import type { Deps, Env } from "./types";

// /laigelhdan/<slug>/print: one rule as printable A4 sheets, built like the /teach sheets (src/teach.ts):
// the lesson, the examples, and a "Which is right?" exercise with its answer key at the bottom.

const MAX_PAIRS = 10;

export async function handleLaigelPrint(req: Request, env: Env, deps: Deps): Promise<Response | null> {
  const m = /^\/laigelhdan\/([a-z0-9-]{1,60})\/print$/.exec(new URL(req.url).pathname);
  if (!m || req.method !== "GET") return null;
  const r = (await publicRules(env, deps.now())).find((x) => x.slug === m[1]);
  if (!r) return null;
  const credit = esc(`Rule by ${r.author}${r.source ? `, ${r.source}` : ""}. CC BY 4.0.`);
  const title = `${r.title}: Laigelhdan`;
  const wrong = r.examples.some((e) => e.wrong);
  const pairs = pairsOf(r).slice(0, MAX_PAIRS);
  const table = r.examples.length
    ? `<table class="tp-t"><thead><tr><th>Right</th>${wrong ? "<th>Not right</th>" : ""}<th>Note</th></tr></thead><tbody>${r.examples.map((e) => `<tr><td lang="pck">${esc(e.right)}</td>${wrong ? `<td lang="pck">${esc(e.wrong)}</td>` : ""}<td>${esc(e.note)}</td></tr>`).join("")}</tbody></table>` : "";
  const letters = pairs.map((e, i) => (wrongFirst(r.slug, i) ? [e.wrong, e.right] : [e.right, e.wrong]));
  const exercise = pairs.length
    ? sub("Which is right?", "Circle the spelling that is right in each line. The answer key is at the bottom.")
      + `<table class="tp-t"><tbody>${letters.map((o, i) => `<tr><td class="tp-n">${i + 1}</td><td lang="pck">a) ${esc(o[0])}</td><td lang="pck">b) ${esc(o[1])}</td></tr>`).join("")}</tbody></table>`
      + `<div class="tp-key-line"><h4 class="tp-h4">Answer key</h4><p>${pairs.map((e, i) => `${i + 1} ${letters[i]![0] === e.right ? "a" : "b"}`).join(" · ")}</p></div>`
    : "";
  const W = `paite.lamkalabs.com/laigelhdan/${esc(r.slug)}`;
  const sheets = [
    sheet(head(r.title, r.title_en || "Laigelhdan: how we write Paite", `By ${r.author}`) + `<div class="tp-lesson" lang="pck">${renderBody(r.body)}</div>`, title, table || exercise ? "" : credit, "", W),
    ...(table ? [sheet(sub("Examples", "Read each pair aloud.") + table, title, exercise ? "" : credit, "", W)] : []),
    ...(exercise ? [sheet(exercise, title, credit, "", W)] : []),
  ];
  const bar = '<style>.tp-lesson p{margin:0 0 1em!important}.tp-key-line{margin-top:auto}</style><div class="tp-bar"><button type="button" class="ln-b ln-go" id="tp-print">Print or save as PDF</button><a class="ln-b" href="/laigelhdan/' + esc(r.slug) + '">Back to the rule</a></div>';
  const page = shell(`${r.title} · Laigelhdan`, `A free printable Laigelhdan sheet: ${r.title}.`, `/laigelhdan/${r.slug}/print`, r.title, "Print it on A4, or save it as a PDF.", [`/laigelhdan/${r.slug}`, "Laigelhdan"], bar + sheets.join(""));
  return new Response(page, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=300" } });
}
