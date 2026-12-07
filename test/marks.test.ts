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
  ["[[place:Lamka|our town]]", "<p>our town</p>", "our town"],
  ["[[<b>]]", "<p>&lt;b&gt;</p>", "&lt;b&gt;"],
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
  ["1. a\n2. b\n5. c\n6. d", "<ol class=\"roster\"><li>a</li><li>b</li><li value=\"5\">c</li><li>d</li></ol>", "1. a\n2. b\n5. c\n6. d"],
  ["1. a\nmore\n2. b", "<ol><li>a<br>more</li><li>b</li></ol>", "1. a\nmore\n2. b"],
  ["- a\nmore\n- b", "<ul><li>a<br>more</li><li>b</li></ul>", "- a\nmore\n- b"],
  ["- a\n\n- b", "<ul class=\"loose\"><li>a</li><li>b</li></ul>", "- a\n\n- b"],
  ["1. a\n\n2. b\n\n3. c", "<ol class=\"loose\"><li>a</li><li>b</li><li>c</li></ol>", "1. a\n\n2. b\n\n3. c"],
  ["1. Dal Tung Nung\n2. Pam Cin Khup, Secy\n3. Khup Suan Cin\n4. Kho Sian Khai", "<ol class=\"roster\"><li>Dal Tung Nung</li><li>Pam Cin Khup, Secy</li><li>Khup Suan Cin</li><li>Kho Sian Khai</li></ol>", "1. Dal Tung Nung\n2. Pam Cin Khup, Secy\n3. Khup Suan Cin\n4. Kho Sian Khai"],
  ["- a\n- b\n- c", "<ul><li>a</li><li>b</li><li>c</li></ul>", "- a\n- b\n- c"],
  ["- a\n- b\n- c\n- this item is much longer than forty characters", "<ul><li>a</li><li>b</li><li>c</li><li>this item is much longer than forty characters</li></ul>", "- a\n- b\n- c\n- this item is much longer than forty characters"],
  ["- a\n\n1. b", "<ul><li>a</li></ul><ol><li>b</li></ol>", "- a\n\n1. b"],
  ["Intro\n1. a\n2. b", "<p>Intro</p><ol><li>a</li><li>b</li></ol>", "Intro\n1. a\n2. b"],
  // Magazine tools (plans/editor-v2.md)
  ["# One\n## Two\n### Three", "<h2>One</h2><h3>Two</h3><h4>Three</h4>", "# One\n## Two\n### Three"],
  ["#tag and #4", "<p>#tag and #4</p>", "#tag and #4"],
  ["Intro\n# Head\nBody", "<p>Intro</p><h2>Head</h2><p>Body</p>", "Intro\n# Head\nBody"],
  ["See [the map](https://example.com/a_b?x=1&y=2).", "<p>See <a href=\"https://example.com/a_b?x=1&amp;y=2\" rel=\"nofollow noopener\" target=\"_blank\">the map</a>.</p>", "See <a href=\"https://example.com/a_b?x=1&amp;y=2\" rel=\"nofollow noopener\" target=\"_blank\">the map</a>."],
  ["[*bold* link](mailto:a@b.c)", "<p><a href=\"mailto:a@b.c\" rel=\"nofollow noopener\" target=\"_blank\"><strong>bold</strong> link</a></p>", "<a href=\"mailto:a@b.c\" rel=\"nofollow noopener\" target=\"_blank\"><strong>bold</strong> link</a>"],
  ["[bad](javascript:alert(1))", "<p>[bad](javascript:alert(1))</p>", "[bad](javascript:alert(1))"],
  ["[x](https://a.com/\"onmouseover=y)", "<p><a href=\"https://a.com/&quot;onmouseover=y\" rel=\"nofollow noopener\" target=\"_blank\">x</a></p>", "<a href=\"https://a.com/&quot;onmouseover=y\" rel=\"nofollow noopener\" target=\"_blank\">x</a>"],
  ["Said so[^1] and more[^b].\n\n[^b]: Second.\n[^1]: First *note*.", "<p>Said so<sup class=\"fn\"><a href=\"#fn-1\">1</a></sup> and more<sup class=\"fn\"><a href=\"#fn-2\">2</a></sup>.</p><ol class=\"notes\"><li id=\"fn-1\">First <strong>note</strong>.</li><li id=\"fn-2\">Second.</li></ol>", "Said so and more.\n\n[^b]: Second.\n[^1]: First <strong>note</strong>."],
  [">> A line to remember\n>> and its end", "<blockquote class=\"pull\">A line to remember<br>and its end</blockquote>", "&gt;&gt; A line to remember\n&gt;&gt; and its end"],
  ["a\n***\nb\n---\nc", "<p>a</p><hr><p>b</p><hr><p>c</p>", "a\n***\nb\n---\nc"],
  ["^^Lamka^^ and x^2^", "<p><span class=\"sc\">Lamka</span> and x<sup>2</sup></p>", "<span class=\"sc\">Lamka</span> and x<sup>2</sup>"],
  ["a ^ b ^ c", "<p>a ^ b ^ c</p>", "a ^ b ^ c"],
  [":::center\nIn the middle\n:::\nAfter", "<div class=\"al-center\"><p>In the middle</p></div><p>After</p>", ":::center\nIn the middle\n:::\nAfter"],
  [":::poem\n  Line one\nLine two\n\nVerse two\n:::", "<div class=\"poem\">Line one<br>Line two<br><br>Verse two</div>", ":::poem\nLine one\nLine two\n\nVerse two\n:::"],
  [":::dropcap\nOnce upon a time.\n:::", "<div class=\"dropcap\"><p>Once upon a time.</p></div>", ":::dropcap\nOnce upon a time.\n:::"],
  [":::left\nx\n:::", "<p>:::left<br>x<br>:::</p>", ":::left\nx\n:::"],
  ["| Name | Age |\n|---|:---:|\n| *Thang* | 9 |", "<div class=\"tbl\"><table><thead><tr><th>Name</th><th class=\"c\">Age</th></tr></thead><tbody><tr><td><strong>Thang</strong></td><td class=\"c\">9</td></tr></tbody></table></div>", "| Name | Age |\n|---|:---:|\n| <strong>Thang</strong> | 9 |"],
  ["| not | a table |\nnext", "<p>| not | a table |</p><p>next</p>", "| not | a table |\nnext"],
  ["![The river at dusk](img:ab12cd34ef \"Photo: Lal\")", "<figure><img src=\"/img/ab12cd34ef\" alt=\"The river at dusk\" loading=\"lazy\" decoding=\"async\"><figcaption>The river at dusk <span class=\"credit\">Photo: Lal</span></figcaption></figure>", "![The river at dusk](img:ab12cd34ef &quot;Photo: Lal&quot;)"],
  ["![x](https://evil.example/a.png)", "<p>!<a href=\"https://evil.example/a.png\" rel=\"nofollow noopener\" target=\"_blank\">x</a></p>", "!<a href=\"https://evil.example/a.png\" rel=\"nofollow noopener\" target=\"_blank\">x</a>"],
  ["![\"><script>](img:ab12cd34ef)", "<figure><img src=\"/img/ab12cd34ef\" alt=\"&quot;&gt;&lt;script&gt;\" loading=\"lazy\" decoding=\"async\"><figcaption>&quot;&gt;&lt;script&gt;</figcaption></figure>", "![&quot;&gt;&lt;script&gt;](img:ab12cd34ef)"],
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
  ["# Head\n## *Sub*\n>> pull\nText[^1]\n\n[^1]: The note.", "Head\nSub\npull\nText\n\nThe note."],
  ["[the map](https://a.com) ^^Lamka^^ x^2^", "the map Lamka x2"],
  ["a\n***\n:::poem\nline\n:::\n![c](img:ab12cd34ef \"cr\")\nb", "a\nline\nb"],
  ["| A | B |\n|---|---|\n| 1 | *2* |", "A | B\n1 | 2"],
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
      const tags = new Set([...html.matchAll(/<\/?([a-z][a-z0-9]*)/g)].map((x) => x[1]));
      expect([...tags].every((t) => ["p", "br", "strong", "em", "s", "code", "pre", "ul", "ol", "li", "blockquote", "h2", "h3", "h4", "a", "sup", "span", "hr", "div", "table", "thead", "tbody", "tr", "th", "td", "figure", "img", "figcaption"].includes(t))).toBe(true);
    });
  });
}

describe("marks copies agree", () => {
  it("server and browser give the same output for every case", () => {
    for (const [input] of TABLE) for (const block of [true, false]) expect(browser.renderMarks(input, { block })).toBe(renderMarks(input, { block }));
    for (const [input] of PLAIN) expect(browser.plainMarks(input)).toBe(plainMarks(input));
  });
});
