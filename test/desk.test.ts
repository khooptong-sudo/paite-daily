import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS module without types
import { serialize, countWords } from "../editor-src/serialize.js";
import { renderMarks } from "../src/marks";

const t = (text: string, marks?: { type: string; attrs?: Record<string, unknown> }[]) => ({ type: "text", text, ...(marks ? { marks } : {}) });
const p = (...content: unknown[]) => ({ type: "paragraph", content });
const doc = (...content: unknown[]) => ({ type: "doc", content });

describe("desk serializer: editor document → marker text", () => {
  it("writes inline marks, keeping spaces outside the markers", () => {
    expect(serialize(doc(p(t("a "), t("bold ", [{ type: "bold" }]), t("and "), t("both", [{ type: "bold" }, { type: "italic" }]))))).toBe("a *bold* and *_both_*");
  });
  it("merges a run that shares a mark", () => {
    expect(serialize(doc(p(t("one ", [{ type: "bold" }]), t("two", [{ type: "bold" }, { type: "italic" }]))))).toBe("*one _two_*");
  });
  it("links only safe addresses", () => {
    const link = (href: string) => [{ type: "link", attrs: { href } }];
    expect(serialize(doc(p(t("map", link("https://a.com/x_y")))))).toBe("[map](https://a.com/x_y)");
    expect(serialize(doc(p(t("bad", link("javascript:alert(1)")))))).toBe("bad");
  });
  it("small caps, superscript, monospace, strike", () => {
    expect(serialize(doc(p(t("Lamka", [{ type: "smallCaps" }]), t(" x"), t("2", [{ type: "superscript" }]), t(" "), t("c", [{ type: "code" }]), t(" "), t("s", [{ type: "strike" }]))))).toBe("^^Lamka^^ x^2^ `c` ~s~");
  });
  it("never lets a marker cross a line break", () => {
    expect(serialize(doc(p(t("a", [{ type: "bold" }]), { type: "hardBreak", marks: [{ type: "bold" }] }, t("b", [{ type: "bold" }]))))).toBe("*a*\n*b*");
  });
  it("headings, quotes, pull quotes, lists, rules, code", () => {
    const out = serialize(doc(
      { type: "heading", attrs: { level: 2 }, content: [t("Two")] },
      { type: "blockquote", attrs: { pull: false }, content: [p(t("said"))] },
      { type: "blockquote", attrs: { pull: true }, content: [p(t("remember"))] },
      { type: "bulletList", content: [{ type: "listItem", content: [p(t("a"))] }, { type: "listItem", content: [p(t("b"))] }] },
      { type: "orderedList", attrs: { start: 3 }, content: [{ type: "listItem", content: [p(t("c"))] }] },
      { type: "horizontalRule" },
      { type: "codeBlock", content: [t("x *y*")] },
    ));
    expect(out).toBe("## Two\n\n> said\n\n>> remember\n\n- a\n- b\n\n3. c\n\n***\n\n```\nx *y*\n```");
  });
  it("aligned, poem and drop-cap blocks", () => {
    expect(serialize(doc({ type: "box", attrs: { kind: "center" }, content: [p(t("mid"))] }))).toBe(":::center\nmid\n:::");
    expect(serialize(doc({ type: "poem", content: [t("one"), { type: "hardBreak" }, { type: "hardBreak" }, t("two")] }))).toBe(":::poem\none\n\ntwo\n:::");
    expect(serialize(doc({ type: "box", attrs: { kind: "dropcap" }, content: [p(t("Once"))] }))).toBe(":::dropcap\nOnce\n:::");
  });
  it("tables, figures and footnotes", () => {
    const cell = (type: string, s: string) => ({ type, content: [p(t(s))] });
    const out = serialize(doc(
      { type: "table", content: [{ type: "tableRow", content: [cell("tableHeader", "Year"), cell("tableHeader", "A|B")] }, { type: "tableRow", content: [cell("tableCell", "1950"), cell("tableCell", "2,000")] }] },
      { type: "figure", attrs: { id: "ab12cd34ef", caption: "The [river]", credit: 'Photo "Lal"' } },
      p(t("Said"), { type: "footnoteRef", attrs: { id: "1" } }),
      { type: "footnoteDef", attrs: { id: "1" }, content: [t("A note.")] },
    ));
    expect(out).toBe("| Year | A/B |\n| --- | --- |\n| 1950 | 2,000 |\n\n![The river](img:ab12cd34ef \"Photo 'Lal'\")\n\nSaid[^1]\n\n[^1]: A note.");
  });
  it("drops a figure with a bad id and empty footnotes", () => {
    expect(serialize(doc({ type: "figure", attrs: { id: "../x", caption: "c" } }, p(t("a")), { type: "footnoteDef", attrs: { id: "2" }, content: [] }))).toBe("a");
  });
  it("what it writes renders back to the same structure", () => {
    const text = serialize(doc(
      { type: "heading", attrs: { level: 1 }, content: [t("Title")] },
      p(t("Hello "), t("world", [{ type: "bold" }]), { type: "footnoteRef", attrs: { id: "1" } }),
      { type: "footnoteDef", attrs: { id: "1" }, content: [t("Note")] },
    ));
    expect(renderMarks(text, { block: true })).toBe('<h2>Title</h2><p>Hello <strong>world</strong><sup class="fn"><a href="#fn-1">1</a></sup></p><ol class="notes"><li id="fn-1">Note</li></ol>');
  });
  it("counts words", () => {
    expect(countWords("Ka lung a dam hi, isn't it — 2,000 people")).toBe(9);
  });
});
