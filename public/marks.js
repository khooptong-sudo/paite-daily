// WhatsApp-style formatting. Keep in step with src/marks.ts (the server copy); test/marks.test.ts runs both.
// renderMarks escapes everything first, so its output is safe to assign to innerHTML. Nothing else is.
(function (root) {
  "use strict";
  var TAG = { "*": "strong", "_": "em", "~": "s", "`": "code" };
  var edge = function (c) { return c === undefined || !/[\p{L}\p{N}]/u.test(c); };
  var space = function (c) { return /\s/.test(c); };
  var esc = function (s) { return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"); };

  function closer(s, i, m) {
    for (var j = i + 2; j < s.length; j++) if (s[j] === m && !space(s[j - 1]) && edge(s[j + 1])) return j;
    return -1;
  }
  function inline(s, wrap) {
    var out = "";
    for (var i = 0; i < s.length;) {
      var m = s[i], tag = TAG[m];
      if (tag && edge(s[i - 1]) && i + 1 < s.length && !space(s[i + 1]) && s[i + 1] !== m) {
        var j = closer(s, i, m);
        if (j > 0) {
          var inner = s.slice(i + 1, j);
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
  var html = function (tag, inner) { return "<" + tag + ">" + inner + "</" + tag + ">"; };
  var FENCE = "```([\\s\\S]+?)```";
  var trimNl = function (s) { return s.replace(/^\n+|\n+$/g, ""); };

  function listHtml(kind, items, loose) {
    var exp = items[0].n;
    var lis = items.map(function (x, i) {
      var v = kind === "ol" && i > 0 && x.n !== exp ? ' value="' + x.n + '"' : "";
      exp = x.n + 1;
      return "<li" + v + ">" + x.h + "</li>";
    }).join("");
    var start = kind === "ol" && items[0].n !== 1 ? ' start="' + items[0].n + '"' : "";
    return "<" + kind + start + (loose ? ' class="loose"' : "") + ">" + lis + "</" + kind + ">";
  }

  function blocks(seg) {
    var out = "", para = [], quote = [], kind = "", items = [], loose = false, gap = false;
    function flushText() {
      if (para.length) out += "<p>" + para.join("<br>") + "</p>";
      if (quote.length) out += "<blockquote>" + quote.join("<br>") + "</blockquote>";
      para = []; quote = [];
    }
    function flushList() {
      if (items.length) out += listHtml(kind, items, loose);
      items = []; kind = ""; loose = false; gap = false;
    }
    function flush() { flushText(); flushList(); }
    function li(k, n, t) {
      flushText();
      if (kind !== k) flushList();
      else if (gap) loose = true;
      gap = false; kind = k; items.push({ n: n, h: inline(t, html) });
    }
    seg.split("\n").forEach(function (raw) {
      var l = raw.trim(), m;
      if (!l) { flushText(); if (items.length) gap = true; return; }
      if ((m = l.match(/^[-*] +(\S.*)$/))) li("ul", 0, m[1]);
      else if ((m = l.match(/^(\d{1,9})\. +(\S.*)$/))) li("ol", Number(m[1]), m[2]);
      else if ((m = l.match(/^&gt; +(\S.*)$/))) { if (!quote.length) flush(); quote.push(inline(m[1], html)); }
      else if (items.length && !gap) items[items.length - 1].h += "<br>" + inline(l, html);
      else { if (!para.length) flush(); para.push(inline(l, html)); }
    });
    flush();
    return out;
  }

  function renderMarks(text, opts) {
    var block = !!(opts && opts.block);
    var t = esc(String(text == null ? "" : text).replace(/\r\n?/g, "\n"));
    return t.split(new RegExp(FENCE)).map(function (seg, k) {
      if (k % 2) return block ? "<pre><code>" + trimNl(seg) + "</code></pre>" : html("code", trimNl(seg));
      return block ? blocks(seg) : seg.split("\n").map(function (l) { return inline(l.trim(), html); }).join("\n");
    }).join("");
  }

  function plainMarks(text) {
    return String(text == null ? "" : text).replace(/\r\n?/g, "\n").split(new RegExp(FENCE)).map(function (seg, k) {
      return k % 2 ? trimNl(seg) : seg.split("\n").map(function (l) { return inline(l.replace(/^(\s*)> /, "$1"), function (_t, inner) { return inner; }); }).join("\n");
    }).join("");
  }

  var api = { renderMarks: renderMarks, plainMarks: plainMarks };
  root.Marks = api;
})(typeof window !== "undefined" ? window : globalThis);
