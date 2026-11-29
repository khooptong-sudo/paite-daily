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

  function blocks(seg) {
    var out = "", para = [], items = [], quote = [], kind = "";
    function flush() {
      if (para.length) out += "<p>" + para.join("<br>") + "</p>";
      if (items.length) out += "<" + kind + ">" + items.map(function (x) { return "<li>" + x + "</li>"; }).join("") + "</" + kind + ">";
      if (quote.length) out += "<blockquote>" + quote.join("<br>") + "</blockquote>";
      para = []; items = []; quote = []; kind = "";
    }
    seg.split("\n").forEach(function (raw) {
      var l = raw.trim(), m;
      if (!l) { flush(); return; }
      if ((m = l.match(/^[-*] +(\S.*)$/))) { if (kind !== "ul") flush(); kind = "ul"; items.push(inline(m[1], html)); }
      else if ((m = l.match(/^\d+\. +(\S.*)$/))) { if (kind !== "ol") flush(); kind = "ol"; items.push(inline(m[1], html)); }
      else if ((m = l.match(/^&gt; +(\S.*)$/))) { if (!quote.length) flush(); quote.push(inline(m[1], html)); }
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
