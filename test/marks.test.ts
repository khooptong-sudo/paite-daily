import { describe, expect, it } from "vitest";
import marksJs from "../public/marks.js?raw";
import { plainMarks, renderMarks } from "../src/marks";

type Marks = { renderMarks: (t: string, o: { block: boolean }) => string; plainMarks: (t: string) => string };
const win: { Marks?: Marks } = {};
new Function("window", marksJs)(win);
const browser = win.Marks!;

// [input, block-mode HTML, inline-mode HTML]
const TABLE: [string, string, string][] = [
  ["", "", ""],
  ["plain text", "<p>plain text</p>", "plain text"],
  ["*bold*", "<p><strong>bold</strong></p>", "<strong>bold</strong>"],
  ["_it_", "<p><em>it</em></p>", "<em>it</em>"],
  ["~gone~", "<p><s>gone</s></p>", "<s>gone</s>"],
  ["`code`", "<p><code>code</code></p>", "<code>code</code>"],
  ["a *b* c _d_ e ~f~", "<p>a <strong>b</strong> c <em>d</em> e <s>f</s></p>", "a <strong>b</strong> c <em>d</em> e <s>f</s>"],
  ["*_bold italic_*", "<p><strong><em>bold italic</em></strong></p>", "<strong><em>bold italic</em></strong>"],
  ["(*bold*), then *more*.", "<p>(<strong>bold</strong>), then <strong>more</strong>.</p>", "(<strong>bold</strong>), then <strong>more</strong>."],
  ["*LIKE THIS*", "<p><strong>LIKE THIS</strong></p>", "<strong>LIKE THIS</strong>"],
  ["`*not bold*`", "<p><code>*not bold*</code></p>", "<code>*not bold*</code>"],
  // Not markers
  ["2*3*4", "<p>2*3*4</p>", "2*3*4"],
  ["snake_case_name", "<p>snake_case_name</p>", "snake_case_name"],
  ["a * b * c", "<p>a * b * c</p>", "a * b * c"],
  ["*unmatched", "<p>*unmatched</p>", "*unmatched"],
  ["unmatched_ and ~", "<p>unmatched_ and ~</p>", "unmatched_ and ~"],
  ["** x **", "<p>** x **</p>", "** x **"],
  ["* not closed *", "<ul><li>not closed *</li></ul>", "* not closed *"],
  ["*a b *", "<p>*a b *</p>", "*a b *"],
  // Markers do not span lines
  ["*a\nb*", "<p>*a<br>b*</p>", "*a\nb*"],
  ["one\ntwo", "<p>one<br>two</p>", "one\ntwo"],
  ["one\r\ntwo\r\n\r\nthree", "<p>one<br>two</p><p>three</p>", "one\ntwo\n\nthree"],
  ["*a*\n*b*", "<p><strong>a</strong><br><strong>b</strong></p>", "<strong>a</strong>\n<strong>b</strong>"],
  // Lists and quotes
  ["- one\n- two", "<ul><li>one</li><li>two</li></ul>", "- one\n- two"],
  ["* one\n* *two*", "<ul><li>one</li><li><strong>two</strong></li></ul>", "* one\n* <strong>two</strong>"],
  ["1. a\n2. b\n10. c", "<ol><li>a</li><li>b</li><li value=\"10\">c</li></ol>", "1. a\n2. b\n10. c"],
  ["Intro\n- a\n- b\nOutro", "<p>Intro</p><ul><li>a</li><li>b<br>Outro</li></ul>", "Intro\n- a\n- b\nOutro"],
  ["- a\n1. b", "<ul><li>a</li></ul><ol><li>b</li></ol>", "- a\n1. b"],
  ["> said\n> twice", "<blockquote>said<br>twice</blockquote>", "&gt; said\n&gt; twice"],
  ["-nospace", "<p>-nospace</p>", "-nospace"],
  // Numbered, continued and merged lists
  ["Heng hlate hian an chanchin chiang zawkin min hrilh thei ang:\n\n1. A na kau hekhuk e, gun titung ah,\nThangtlang leh Hmar pa lu.\n\n2. Ka nau guntui kuamin tai e,\nKa pa`n Phaileng a sat e.\n\n7. A khuah khuan ka zut ta a,\nGun in lung ah ka zut ta a,\nKa phei gun lungin a do.", "<p>Heng hlate hian an chanchin chiang zawkin min hrilh thei ang:</p><ol class=\"loose\"><li>A na kau hekhuk e, gun titung ah,<br>Thangtlang leh Hmar pa lu.</li><li>Ka nau guntui kuamin tai e,<br>Ka pa`n Phaileng a sat e.</li><li value=\"7\">A khuah khuan ka zut ta a,<br>Gun in lung ah ka zut ta a,<br>Ka phei gun lungin a do.</li></ol>", "Heng hlate hian an chanchin chiang zawkin min hrilh thei ang:\n\n1. A na kau hekhuk e, gun titung ah,\nThangtlang leh Hmar pa lu.\n\n2. Ka nau guntui kuamin tai e,\nKa pa`n Phaileng a sat e.\n\n7. A khuah khuan ka zut ta a,\nGun in lung ah ka zut ta a,\nKa phei gun lungin a do."],
  ["3. a\n4. b", "<ol start=\"3\"><li>a</li><li>b</li></ol>", "3. a\n4. b"],
  ["1. a\n2. b\n5. c\n6. d", "<ol><li>a</li><li>b</li><li value=\"5\">c</li><li>d</li></ol>", "1. a\n2. b\n5. c\n6. d"],
  ["1. a\nmore\n2. b", "<ol><li>a<br>more</li><li>b</li></ol>", "1. a\nmore\n2. b"],
  ["- a\nmore\n- b", "<ul><li>a<br>more</li><li>b</li></ul>", "- a\nmore\n- b"],
  ["- a\n\n- b", "<ul class=\"loose\"><li>a</li><li>b</li></ul>", "- a\n\n- b"],
  ["1. a\n\n2. b\n\n3. c", "<ol class=\"loose\"><li>a</li><li>b</li><li>c</li></ol>", "1. a\n\n2. b\n\n3. c"],
  ["- a\n\n1. b", "<ul><li>a</li></ul><ol><li>b</li></ol>", "- a\n\n1. b"],
  ["Intro\n1. a\n2. b", "<p>Intro</p><ol><li>a</li><li>b</li></ol>", "Intro\n1. a\n2. b"],
  // Code blocks
  ["```x *y*\nz```", "<pre><code>x *y*\nz</code></pre>", "<code>x *y*\nz</code>"],
  ["Before\n\n```\ncode\n```\n\nAfter", "<p>Before</p><pre><code>code</code></pre><p>After</p>", "Before\n\n<code>code</code>\n\nAfter"],
  // Paragraphs
  ["a\n\n\nb", "<p>a</p><p>b</p>", "a\n\n\nb"],
  // Injection
  ["<script>alert(1)</script>", "<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>", "&lt;script&gt;alert(1)&lt;/script&gt;"],
  ["*<img onerror=x>*", "<p><strong>&lt;img onerror=x&gt;</strong></p>", "<strong>&lt;img onerror=x&gt;</strong>"],
  ['"q" & \'s\'', "<p>&quot;q&quot; &amp; &#39;s&#39;</p>", "&quot;q&quot; &amp; &#39;s&#39;"],
  ["```<b>x</b>```", "<pre><code>&lt;b&gt;x&lt;/b&gt;</code></pre>", "<code>&lt;b&gt;x&lt;/b&gt;</code>"],
];

const PLAIN: [string, string][] = [
  ["", ""],
  ["*Lamka* is _older_", "Lamka is older"],
  ["*_both_* ~x~ `y`", "both x y"],
  ["2*3*4 snake_case_name a * b * c", "2*3*4 snake_case_name a * b * c"],
  ["- *a*\n1. _b_\n> c", "- a\n1. b\nc"],
  ["Intro\n```\n*raw*\n```\nOutro", "Intro\n*raw*\nOutro"],
  ["*a\nb*", "*a\nb*"],
  ["one\r\ntwo", "one\ntwo"],
];

for (const [name, m] of [["server", { renderMarks, plainMarks }], ["browser", browser]] as const) {
  describe(`marks (${name})`, () => {
    it.each(TABLE)("renders %j", (input, block, inline) => {
      expect(m.renderMarks(input, { block: true })).toBe(block);
      expect(m.renderMarks(input, { block: false })).toBe(inline);
    });
    it.each(PLAIN)("plainMarks %j", (input, out) => {
      expect(m.plainMarks(input)).toBe(out);
    });
    it("uses only the allowed tags", () => {
      const html = TABLE.map((r) => m.renderMarks(r[0], { block: true })).join("");
      const tags = new Set([...html.matchAll(/<\/?([a-z]+)/g)].map((x) => x[1]));
      expect([...tags].every((t) => ["p", "br", "strong", "em", "s", "code", "pre", "ul", "ol", "li", "blockquote"].includes(t))).toBe(true);
    });
  });
}

describe("marks copies agree", () => {
  it("server and browser give the same output for every case", () => {
    for (const [input] of TABLE) for (const block of [true, false]) expect(browser.renderMarks(input, { block })).toBe(renderMarks(input, { block }));
    for (const [input] of PLAIN) expect(browser.plainMarks(input)).toBe(plainMarks(input));
  });
});
