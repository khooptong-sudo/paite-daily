import { esc } from "./contributors";

// WhatsApp-style formatting. Keep in step with public/marks.js (the browser copy); test/marks.test.ts runs both.

const TAG: Record<string, string> = { "*": "strong", "_": "em", "~": "s", "`": "code" };
const edge = (c: string | undefined) => c === undefined || !/[\p{L}\p{N}]/u.test(c);
const space = (c: string) => /\s/.test(c);

function closer(s: string, i: number, m: string): number {
  for (let j = i + 2; j < s.length; j++) if (s[j] === m && !space(s[j - 1]) && edge(s[j + 1])) return j;
  return -1;
}
/** Apply the inline markers to one line; wrap builds each marked span. */
function inline(s: string, wrap: (tag: string, inner: string) => string): string {
  let out = "";
  for (let i = 0; i < s.length;) {
    const m = s[i], tag = TAG[m];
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
const html = (tag: string, inner: string) => `<${tag}>${inner}</${tag}>`;
const FENCE = /```([\s\S]+?)```/;
const trimNl = (s: string) => s.replace(/^\n+|\n+$/g, "");

type Item = { n: number; h: string };
function listHtml(kind: string, items: Item[], loose: boolean): string {
  let exp = items[0].n;
  const lis = items.map((x, i) => {
    const v = kind === "ol" && i > 0 && x.n !== exp ? ` value="${x.n}"` : "";
    exp = x.n + 1;
    return `<li${v}>${x.h}</li>`;
  }).join("");
  const start = kind === "ol" && items[0].n !== 1 ? ` start="${items[0].n}"` : "";
  return `<${kind}${start}${loose ? ' class="loose"' : ""}>${lis}</${kind}>`;
}

function blocks(seg: string): string {
  let out = "";
  let para: string[] = [], quote: string[] = [], kind = "", items: Item[] = [], loose = false, gap = false;
  const flushText = () => {
    if (para.length) out += `<p>${para.join("<br>")}</p>`;
    if (quote.length) out += `<blockquote>${quote.join("<br>")}</blockquote>`;
    para = []; quote = [];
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
    if ((m = l.match(/^[-*] +(\S.*)$/))) li("ul", 0, m[1]);
    else if ((m = l.match(/^(\d{1,9})\. +(\S.*)$/))) li("ol", Number(m[1]), m[2]);
    else if ((m = l.match(/^&gt; +(\S.*)$/))) { if (!quote.length) flush(); quote.push(inline(m[1], html)); }
    else if (items.length && !gap) items[items.length - 1].h += "<br>" + inline(l, html);
    else { if (!para.length) flush(); para.push(inline(l, html)); }
  }
  flush();
  return out;
}

/** HTML for WhatsApp-formatted text. Everything is escaped first, so the result is safe to insert as HTML. */
export function renderMarks(text: string, opts: { block: boolean }): string {
  const t = esc(text.replace(/\r\n?/g, "\n"));
  return t.split(new RegExp(FENCE.source)).map((seg, k) => {
    if (k % 2) return opts.block ? `<pre><code>${trimNl(seg)}</code></pre>` : html("code", trimNl(seg));
    return opts.block ? blocks(seg) : seg.split("\n").map((l) => inline(l.trim(), html)).join("\n");
  }).join("");
}

/** The text without its markers: inner text, list bullets and numbers and line breaks stay. */
export function plainMarks(text: string): string {
  return text.replace(/\r\n?/g, "\n").split(new RegExp(FENCE.source)).map((seg, k) =>
    k % 2 ? trimNl(seg) : seg.split("\n").map((l) => inline(l.replace(/^(\s*)> /, "$1"), (_t, inner) => inner)).join("\n")).join("");
}
