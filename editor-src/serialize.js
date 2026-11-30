// The desk editor's document (ProseMirror JSON) → marker text, the format src/marks.ts and
// public/marks.js render (plans/editor-v2.md). Pure: no DOM, so test/desk.test.ts runs it directly.
// The other direction needs no code here: the editor loads Marks.renderMarks(text) as HTML.

const ORDER = ["link", "smallCaps", "superscript", "bold", "italic", "strike", "code"];
const WRAP = { bold: ["*", "*"], italic: ["_", "_"], strike: ["~", "~"], code: ["`", "`"], smallCaps: ["^^", "^^"], superscript: ["^", "^"] };
const SAFE_HREF = /^(?:https?:\/\/|mailto:)[^\s)]+$/;
const BOXES = ["center", "right", "dropcap"];

const markOf = (n, t) => (n.marks || []).find((m) => m.type === t);
function same(a, b, t) {
  const x = markOf(a, t), y = markOf(b, t);
  if (!x || !y) return !x && !y;
  return t !== "link" || x.attrs.href === y.attrs.href;
}
function leaf(n) {
  if (n.type === "text") return n.text || "";
  if (n.type === "hardBreak") return "\n";
  if (n.type === "footnoteRef") return `[^${n.attrs.id}]`;
  return "";
}
/** One marked run. Spaces stay outside the markers, and markers never span a line break. */
function wrapRun(t, inner, mark) {
  return inner.split("\n").map((line) => {
    const m = line.match(/^(\s*)([\s\S]*?)(\s*)$/);
    if (!m[2]) return line;
    let body;
    if (t === "link") { const h = (mark.attrs && mark.attrs.href) || ""; body = SAFE_HREF.test(h) ? `[${m[2]}](${h})` : m[2]; }
    else body = WRAP[t][0] + m[2] + WRAP[t][1];
    return m[1] + body + m[3];
  }).join("\n");
}
function ser(nodes, order) {
  if (!order.length) return nodes.map(leaf).join("");
  const [t, ...rest] = order;
  let out = "";
  for (let i = 0; i < nodes.length;) {
    let j = i + 1;
    while (j < nodes.length && same(nodes[i], nodes[j], t)) j++;
    const inner = ser(nodes.slice(i, j), rest), mark = markOf(nodes[i], t);
    out += mark ? wrapRun(t, inner, mark) : inner;
    i = j;
  }
  return out;
}
export const inlineText = (content) => ser(content || [], ORDER);
const oneLine = (s) => s.replace(/\s*\n\s*/g, " ").trim();
const kids = (n) => n.content || [];

function itemText(li) {
  return kids(li).map((c) => (c.type === "paragraph" ? inlineText(c.content) : block(c))).filter((s) => s !== "").join("\n");
}
function table(n) {
  const rows = kids(n).map((r) => "| " + kids(r).map((c) => oneLine(kids(c).map((p) => inlineText(p.content)).join(" ")).replace(/\|/g, "/")).join(" | ") + " |");
  const cols = kids(kids(n)[0] || {}).length || 1;
  rows.splice(1, 0, "|" + " --- |".repeat(cols));
  return rows.join("\n");
}
function block(n) {
  switch (n.type) {
    case "paragraph": return inlineText(n.content);
    case "heading": return "#".repeat(Math.min(3, Math.max(1, n.attrs.level))) + " " + oneLine(inlineText(n.content));
    case "blockquote": {
      const p = n.attrs && n.attrs.pull ? ">> " : "> ";
      return blocks(kids(n)).split("\n").filter((l) => l.trim()).map((l) => p + l.trim()).join("\n");
    }
    case "bulletList": return kids(n).map((li) => "- " + itemText(li)).join("\n");
    case "orderedList": { let k = (n.attrs && n.attrs.start) || 1; return kids(n).map((li) => `${k++}. ` + itemText(li)).join("\n"); }
    case "codeBlock": return "```\n" + kids(n).map((t) => t.text || "").join("") + "\n```";
    case "horizontalRule": return "***";
    case "box": { const k = BOXES.includes(n.attrs.kind) ? n.attrs.kind : "center"; return `:::${k}\n${blocks(kids(n))}\n:::`; }
    case "poem": return `:::poem\n${inlineText(n.content)}\n:::`;
    case "table": return table(n);
    case "figure": {
      const a = n.attrs || {};
      if (!/^[a-z0-9]{8,40}$/.test(a.id || "")) return "";
      const cap = oneLine(a.caption || "").replace(/[\[\]]/g, ""), credit = oneLine(a.credit || "").replace(/"/g, "'");
      return `![${cap}](img:${a.id}${credit ? ` "${credit}"` : ""})`;
    }
    case "footnoteDef": return "";
    default: return n.content ? blocks(kids(n)) : "";
  }
}
function blocks(list) {
  return list.map(block).filter((s) => s.trim() !== "").join("\n\n");
}
function defs(n, out) {
  if (n.type === "footnoteDef") out.push(`[^${n.attrs.id}]: ${oneLine(inlineText(n.content))}`);
  else kids(n).forEach((c) => defs(c, out));
  return out;
}

/** The whole document as marker text. */
export function serialize(doc) {
  const body = blocks(kids(doc));
  const notes = defs(doc, []).filter((l) => !/\]: $/.test(l));
  return notes.length ? `${body}\n\n${notes.join("\n")}` : body;
}

/** Words in the document's text, for the word count and reading time. */
export function countWords(text) {
  const m = text.match(/[\p{L}\p{N}](?:[\p{L}\p{N}'’-]|,(?=\p{N}))*/gu);
  return m ? m.length : 0;
}
