import { esc } from "./contributors";

// WhatsApp-style formatting, plus the magazine tools (plans/editor-v2.md): headings, links, footnotes,
// pull quotes, section breaks, small caps, superscript, aligned / poem / drop-cap blocks, tables and
// images. Keep in step with public/marks.js (the browser copy); test/marks.test.ts runs both.

const TAG: Record<string, string> = { "*": "strong", "_": "em", "~": "s", "`": "code" };
const edge = (c: string | undefined) => c === undefined || !/[\p{L}\p{N}]/u.test(c);
const space = (c: string) => /\s/.test(c);

type Wrap = (tag: string, inner: string, attr?: string) => string;
const LINK = /^\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)/;
const FNREF = /^\[\^([A-Za-z0-9]{1,12})\](?!:)/;
const WIKILINK = /^\[\[(?:(place|clan|person):)?([^\]\n|]{1,100}?)(?:\|([^\]\n]{1,100}))?\]\]/;
const SC = /^\^\^(\S(?:[^^\n]*?\S)?)\^\^/;
const SUP = /^\^([^\s^]{1,20})\^/;

function closer(s: string, i: number, m: string): number {
  for (let j = i + 2; j < s.length; j++) if (s[j] === m && !space(s[j - 1]) && edge(s[j + 1])) return j;
  return -1;
}
/** Apply the inline markers to one line; wrap builds each marked span. */
function inline(s: string, wrap: Wrap): string {
  let out = "";
  for (let i = 0; i < s.length;) {
    const m = s[i];
    if (m === "[" || m === "^") {
      const rest = s.slice(i);
      let r: RegExpMatchArray | null;
      if (m === "[" && (r = rest.match(WIKILINK))) { out += wrap("ent", r[3] ?? r[2], `${r[1] ?? ""}:${r[2]}`); i += r[0].length; continue; }
      if (m === "[" && (r = rest.match(FNREF))) { out += wrap("fn", r[1]); i += r[0].length; continue; }
      if (m === "[" && (r = rest.match(LINK))) { out += wrap("a", inline(r[1], wrap), r[2]); i += r[0].length; continue; }
      if (m === "^" && (r = rest.match(SC))) { out += wrap("sc", inline(r[1], wrap)); i += r[0].length; continue; }
      if (m === "^" && (r = rest.match(SUP))) { out += wrap("sup", r[1]); i += r[0].length; continue; }
    }
    const tag = TAG[m];
    if (tag && edge(s[i - 1]) && i + 1 < s.length && !space(s[i + 1]) && s[i + 1] !== m) {
      const j = closer(s, i, m);
      if (j > 0) {
        const inner = s.slice(i + 1, j);
        out += wrap(tag, m === "`" ? inner : inline(inner, wrap));
        i = j + 1;
        continue;
      }
    }
    out += m;
    i++;
  }
  return out;
}

/** Footnote numbers for the render in progress (renderMarks is synchronous). */
let NOTES: string[] | null = null;
/** Entity resolver for the render in progress: (type or null, escaped name) gives a page URL, or null for plain text. */
export type LinkResolver = (type: string | null, name: string) => string | null;
let LINKS: LinkResolver | null = null;
const html: Wrap = (tag, inner, attr) => {
  if (tag === "a") return `<a href="${attr}" rel="nofollow noopener" target="_blank">${inner}</a>`;
  if (tag === "ent") {
    const k = attr!.indexOf(":"), url = LINKS?.(k ? attr!.slice(0, k) : null, attr!.slice(k + 1).trim()) ?? null;
    return url ? `<a href="${url}">${inner}</a>` : inner;
  }
  if (tag === "sc") return `<span class="sc">${inner}</span>`;
  if (tag === "fn") {
    if (!NOTES) return "";
    let n = NOTES.indexOf(inner) + 1;
    if (!n) n = NOTES.push(inner);
    return `<sup class="fn"><a href="#fn-${n}">${n}</a></sup>`;
  }
  return `<${tag}>${inner}</${tag}>`;
};
const plain: Wrap = (tag, inner) => (tag === "fn" ? "" : inner);
const FENCE = /```([\s\S]+?)```/;
const BOX = /^:::(center|right|poem|dropcap)[ \t]*\n([\s\S]*?)\n:::[ \t]*$/;
const trimNl = (s: string) => s.replace(/^\n+|\n+$/g, "");

type Item = { n: number; h: string };
/** A roster: four or more one-line items of a few words each (names, places). It flows in columns. */
const isRoster = (items: Item[], loose: boolean) =>
  !loose && items.length >= 4 && items.every((x) => !x.h.includes("<br>") && x.h.replace(/<[^>]*>/g, "").length <= 40);
function listHtml(kind: string, items: Item[], loose: boolean): string {
  let exp = items[0].n;
  const lis = items.map((x, i) => {
    const v = kind === "ol" && i > 0 && x.n !== exp ? ` value="${x.n}"` : "";
    exp = x.n + 1;
    return `<li${v}>${x.h}</li>`;
  }).join("");
  const start = kind === "ol" && items[0].n !== 1 ? ` start="${items[0].n}"` : "";
  const cls = loose ? ' class="loose"' : isRoster(items, loose) ? ' class="roster"' : "";
  return `<${kind}${start}${cls}>${lis}</${kind}>`;
}

const SEP = /^\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?$/;
const cells = (row: string) => row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
/** Pipe rows: a table when the second row is the |---| line, else plain lines. */
function tableHtml(rows: string[]): string {
  if (rows.length < 2 || !SEP.test(rows[1])) return `<p>${rows.map((r) => inline(r, html)).join("<br>")}</p>`;
  const al = cells(rows[1]).map((c) => (/^:-+:$/.test(c) ? ' class="c"' : /^-+:$/.test(c) ? ' class="r"' : ""));
  const tr = (r: string, td: string) => `<tr>${cells(r).map((c, i) => `<${td}${al[i] ?? ""}>${inline(c, html)}</${td}>`).join("")}</tr>`;
  return `<div class="tbl"><table><thead>${tr(rows[0], "th")}</thead><tbody>${rows.slice(2).map((r) => tr(r, "td")).join("")}</tbody></table></div>`;
}

function blocks(seg: string): string {
  let out = "";
  let para: string[] = [], quote: string[] = [], pull: string[] = [], rows: string[] = [], kind = "", items: Item[] = [], loose = false, gap = false;
  const flushText = () => {
    if (para.length) out += `<p>${para.join("<br>")}</p>`;
    if (quote.length) out += `<blockquote>${quote.join("<br>")}</blockquote>`;
    if (pull.length) out += `<blockquote class="pull">${pull.join("<br>")}</blockquote>`;
    if (rows.length) out += tableHtml(rows);
    para = []; quote = []; pull = []; rows = [];
  };
  const flushList = () => {
    if (items.length) out += listHtml(kind, items, loose);
    items = []; kind = ""; loose = false; gap = false;
  };
  const flush = () => { flushText(); flushList(); };
  for (const raw of seg.split("\n")) {
    const l = raw.trim();
    let m: RegExpMatchArray | null;
    if (!l) { flushText(); if (items.length) gap = true; continue; }
    const li = (k: string, n: number, t: string) => {
      flushText();
      if (kind !== k) flushList();
      else if (gap) loose = true;
      gap = false; kind = k; items.push({ n, h: inline(t, html) });
    };
    if (l[0] === "|") { if (!rows.length) flush(); rows.push(l); continue; }
    if (rows.length) flushText();
    if ((m = l.match(/^(#{1,3}) +(\S.*)$/))) { flush(); const h = m[1].length + 1; out += `<h${h}>${inline(m[2], html)}</h${h}>`; }
    else if (/^(?:\*[ \t]*){3,}$|^-{3,}$/.test(l)) { flush(); out += "<hr>"; }
    else if ((m = l.match(/^!\[([^\]\n]*)\]\(img:([a-z0-9]{8,40})(?: +&quot;(.*?)&quot;)?\)$/))) {
      flush();
      const cap = m[1] ? inline(m[1], html) : "", credit = m[3] ? ` <span class="credit">${m[3]}</span>` : "";
      out += `<figure><img src="/img/${m[2]}" alt="${m[1]}" loading="lazy" decoding="async">${cap || credit ? `<figcaption>${cap}${credit}</figcaption>` : ""}</figure>`;
    }
    else if ((m = l.match(/^[-*] +(\S.*)$/))) li("ul", 0, m[1]);
    else if ((m = l.match(/^(\d{1,9})\. +(\S.*)$/))) li("ol", Number(m[1]), m[2]);
    else if ((m = l.match(/^&gt;&gt; +(\S.*)$/))) { if (!pull.length) flush(); pull.push(inline(m[1], html)); }
    else if ((m = l.match(/^&gt; +(\S.*)$/))) { if (!quote.length) flush(); quote.push(inline(m[1], html)); }
    else if (items.length && !gap) items[items.length - 1].h += "<br>" + inline(l, html);
    else { if (!para.length) flush(); para.push(inline(l, html)); }
  }
  flush();
  return out;
}

/** Aligned, poem and drop-cap blocks (:::name … :::), then the ordinary blocks between them. */
function boxed(seg: string): string {
  const parts = seg.split(new RegExp(BOX.source, "m"));
  let out = "";
  for (let k = 0; k < parts.length; k += 3) {
    out += blocks(parts[k]);
    if (k + 2 >= parts.length) break;
    const name = parts[k + 1], inner = parts[k + 2];
    out += name === "poem"
      ? `<div class="poem">${inner.split("\n").map((l) => inline(l.trim(), html)).join("<br>")}</div>`
      : `<div class="${name === "dropcap" ? "dropcap" : "al-" + name}">${blocks(inner)}</div>`;
  }
  return out;
}

/** HTML for formatted text. Everything is escaped first, so the result is safe to insert as HTML. */
export function renderMarks(text: string, opts: { block: boolean; links?: LinkResolver }): string {
  let t = esc(text.replace(/\r\n?/g, "\n"));
  const defs = new Map<string, string>();
  if (opts.block) t = t.replace(/^[ \t]*\[\^([A-Za-z0-9]{1,12})\]: +(\S.*)$/gm, (_m, id: string, note: string) => { if (!defs.has(id)) defs.set(id, note); return ""; });
  NOTES = opts.block ? [] : null;
  LINKS = opts.links ?? null;
  try {
    let out = t.split(new RegExp(FENCE.source)).map((seg, k) => {
      if (k % 2) return opts.block ? `<pre><code>${trimNl(seg)}</code></pre>` : html("code", trimNl(seg));
      return opts.block ? boxed(seg) : seg.split("\n").map((l) => inline(l.trim(), html)).join("\n");
    }).join("");
    if (NOTES && (NOTES.length || defs.size)) {
      const order = NOTES;
      for (const id of defs.keys()) if (!order.includes(id)) order.push(id);
      out += `<ol class="notes">${order.map((id, i) => `<li id="fn-${i + 1}">${defs.has(id) ? inline(defs.get(id)!, html) : ""}</li>`).join("")}</ol>`;
    }
    return out;
  } finally {
    NOTES = null;
    LINKS = null;
  }
}

const DROP = /^\s*(?::::(?:center|right|poem|dropcap)?|\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?|(?:\*[ \t]*){3,}|!\[[^\]\n]*\]\(img:[a-z0-9]{8,40}(?: +"[^"\n]*")?\))\s*$/;
/** The text without its markers: inner text, list bullets and numbers and line breaks stay.
    Headings, quotes and footnote notes keep their words; images, section breaks, block fences,
    table rules and footnote numbers go; table cells are joined with " | ". */
export function plainMarks(text: string): string {
  return text.replace(/\r\n?/g, "\n").split(new RegExp(FENCE.source)).map((seg, k) => {
    if (k % 2) return trimNl(seg);
    return seg.split("\n").filter((l) => !DROP.test(l)).map((l) => {
      let x = l.replace(/^(\s*)(?:>> |> |#{1,3} +|\[\^[A-Za-z0-9]{1,12}\]: +)/, "$1");
      if (/^\s*\|.*\|\s*$/.test(x)) x = cells(x).join(" | ");
      return inline(x, plain);
    }).join("\n");
  }).join("");
}

/** The [[type:name|label]] links in raw (unescaped) text, as { type, name } with the name lower-cased. */
export function wikiLinks(text: string): { type: string | null; name: string }[] {
  return [...text.matchAll(new RegExp(WIKILINK.source.slice(1), "g"))].map((m) => ({ type: m[1] ?? null, name: m[2].trim().toLowerCase() }));
}
