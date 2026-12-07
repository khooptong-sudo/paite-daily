// WhatsApp-style formatting, plus the magazine tools (plans/editor-v2.md). Keep in step with
// src/marks.ts (the server copy); test/marks.test.ts runs both.
// renderMarks escapes everything first, so its output is safe to assign to innerHTML. Nothing else is.
(function (root) {
  "use strict";
  var TAG = { "*": "strong", "_": "em", "~": "s", "`": "code" };
  var edge = function (c) { return c === undefined || !/[\p{L}\p{N}]/u.test(c); };
  var space = function (c) { return /\s/.test(c); };
  var esc = function (s) { return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"); };
  var LINK = /^\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)/;
  var WIKILINK = /^\[\[(?:(place|clan|person):)?([^\]\n|]{1,100}?)(?:\|([^\]\n]{1,100}))?\]\]/;
  var FNREF = /^\[\^([A-Za-z0-9]{1,12})\](?!:)/;
  var SC = /^\^\^(\S(?:[^^\n]*?\S)?)\^\^/;
  var SUP = /^\^([^\s^]{1,20})\^/;

  function closer(s, i, m) {
    for (var j = i + 2; j < s.length; j++) if (s[j] === m && !space(s[j - 1]) && edge(s[j + 1])) return j;
    return -1;
  }
  function inline(s, wrap) {
    var out = "";
    for (var i = 0; i < s.length;) {
      var m = s[i];
      if (m === "[" || m === "^") {
        var rest = s.slice(i), r;
        if (m === "[" && (r = rest.match(WIKILINK))) { out += wrap("ent", r[3] || r[2]); i += r[0].length; continue; }
        if (m === "[" && (r = rest.match(FNREF))) { out += wrap("fn", r[1]); i += r[0].length; continue; }
        if (m === "[" && (r = rest.match(LINK))) { out += wrap("a", inline(r[1], wrap), r[2]); i += r[0].length; continue; }
        if (m === "^" && (r = rest.match(SC))) { out += wrap("sc", inline(r[1], wrap)); i += r[0].length; continue; }
        if (m === "^" && (r = rest.match(SUP))) { out += wrap("sup", r[1]); i += r[0].length; continue; }
      }
      var tag = TAG[m];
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

  var NOTES = null;
  function html(tag, inner, attr) {
    if (tag === "a") return '<a href="' + attr + '" rel="nofollow noopener" target="_blank">' + inner + "</a>";
    if (tag === "ent") return inner;
    if (tag === "sc") return '<span class="sc">' + inner + "</span>";
    if (tag === "fn") {
      if (!NOTES) return "";
      var n = NOTES.indexOf(inner) + 1;
      if (!n) n = NOTES.push(inner);
      return '<sup class="fn"><a href="#fn-' + n + '">' + n + "</a></sup>";
    }
    return "<" + tag + ">" + inner + "</" + tag + ">";
  }
  function plain(tag, inner) { return tag === "fn" ? "" : inner; }
  var FENCE = /```([\s\S]+?)```/;
  var BOX = /^:::(center|right|poem|dropcap)[ \t]*\n([\s\S]*?)\n:::[ \t]*$/;
  function trimNl(s) { return s.replace(/^\n+|\n+$/g, ""); }

  // A roster: four or more one-line items of a few words each (names, places). It flows in columns.
  function isRoster(items, loose) {
    return !loose && items.length >= 4 && items.every(function (x) { return x.h.indexOf("<br>") < 0 && x.h.replace(/<[^>]*>/g, "").length <= 40; });
  }
  function listHtml(kind, items, loose) {
    var exp = items[0].n;
    var lis = items.map(function (x, i) {
      var v = kind === "ol" && i > 0 && x.n !== exp ? ' value="' + x.n + '"' : "";
      exp = x.n + 1;
      return "<li" + v + ">" + x.h + "</li>";
    }).join("");
    var start = kind === "ol" && items[0].n !== 1 ? ' start="' + items[0].n + '"' : "";
    var cls = loose ? ' class="loose"' : isRoster(items, loose) ? ' class="roster"' : "";
    return "<" + kind + start + cls + ">" + lis + "</" + kind + ">";
  }

  var SEP = /^\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?$/;
  function cells(row) { return row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(function (c) { return c.trim(); }); }
  function tableHtml(rows) {
    if (rows.length < 2 || !SEP.test(rows[1])) return "<p>" + rows.map(function (r) { return inline(r, html); }).join("<br>") + "</p>";
    var al = cells(rows[1]).map(function (c) { return /^:-+:$/.test(c) ? ' class="c"' : /^-+:$/.test(c) ? ' class="r"' : ""; });
    var tr = function (r, td) {
      return "<tr>" + cells(r).map(function (c, i) { return "<" + td + (al[i] !== undefined ? al[i] : "") + ">" + inline(c, html) + "</" + td + ">"; }).join("") + "</tr>";
    };
    return '<div class="tbl"><table><thead>' + tr(rows[0], "th") + "</thead><tbody>" + rows.slice(2).map(function (r) { return tr(r, "td"); }).join("") + "</tbody></table></div>";
  }

  function blocks(seg) {
    var out = "";
    var para = [], quote = [], pull = [], rows = [], kind = "", items = [], loose = false, gap = false;
    function flushText() {
      if (para.length) out += "<p>" + para.join("<br>") + "</p>";
      if (quote.length) out += "<blockquote>" + quote.join("<br>") + "</blockquote>";
      if (pull.length) out += '<blockquote class="pull">' + pull.join("<br>") + "</blockquote>";
      if (rows.length) out += tableHtml(rows);
      para = []; quote = []; pull = []; rows = [];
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
      if (l[0] === "|") { if (!rows.length) flush(); rows.push(l); return; }
      if (rows.length) flushText();
      if ((m = l.match(/^(#{1,3}) +(\S.*)$/))) { flush(); var h = m[1].length + 1; out += "<h" + h + ">" + inline(m[2], html) + "</h" + h + ">"; }
      else if (/^(?:\*[ \t]*){3,}$|^-{3,}$/.test(l)) { flush(); out += "<hr>"; }
      else if ((m = l.match(/^!\[([^\]\n]*)\]\(img:([a-z0-9]{8,40})(?: +&quot;(.*?)&quot;)?\)$/))) {
        flush();
        var cap = m[1] ? inline(m[1], html) : "", credit = m[3] ? ' <span class="credit">' + m[3] + "</span>" : "";
        out += '<figure><img src="/img/' + m[2] + '" alt="' + m[1] + '" loading="lazy" decoding="async">' + (cap || credit ? "<figcaption>" + cap + credit + "</figcaption>" : "") + "</figure>";
      }
      else if ((m = l.match(/^[-*] +(\S.*)$/))) li("ul", 0, m[1]);
      else if ((m = l.match(/^(\d{1,9})\. +(\S.*)$/))) li("ol", Number(m[1]), m[2]);
      else if ((m = l.match(/^&gt;&gt; +(\S.*)$/))) { if (!pull.length) flush(); pull.push(inline(m[1], html)); }
      else if ((m = l.match(/^&gt; +(\S.*)$/))) { if (!quote.length) flush(); quote.push(inline(m[1], html)); }
      else if (items.length && !gap) items[items.length - 1].h += "<br>" + inline(l, html);
      else { if (!para.length) flush(); para.push(inline(l, html)); }
    });
    flush();
    return out;
  }

  function boxed(seg) {
    var parts = seg.split(new RegExp(BOX.source, "m"));
    var out = "";
    for (var k = 0; k < parts.length; k += 3) {
      out += blocks(parts[k]);
      if (k + 2 >= parts.length) break;
      var name = parts[k + 1], inner = parts[k + 2];
      out += name === "poem"
        ? '<div class="poem">' + inner.split("\n").map(function (l) { return inline(l.trim(), html); }).join("<br>") + "</div>"
        : '<div class="' + (name === "dropcap" ? "dropcap" : "al-" + name) + '">' + blocks(inner) + "</div>";
    }
    return out;
  }

  function renderMarks(text, opts) {
    var block = !!(opts && opts.block);
    var t = esc(String(text == null ? "" : text).replace(/\r\n?/g, "\n"));
    var defs = new Map();
    if (block) t = t.replace(/^[ \t]*\[\^([A-Za-z0-9]{1,12})\]: +(\S.*)$/gm, function (_m, id, note) { if (!defs.has(id)) defs.set(id, note); return ""; });
    NOTES = block ? [] : null;
    try {
      var out = t.split(new RegExp(FENCE.source)).map(function (seg, k) {
        if (k % 2) return block ? "<pre><code>" + trimNl(seg) + "</code></pre>" : html("code", trimNl(seg));
        return block ? boxed(seg) : seg.split("\n").map(function (l) { return inline(l.trim(), html); }).join("\n");
      }).join("");
      if (NOTES && (NOTES.length || defs.size)) {
        var order = NOTES;
        defs.forEach(function (_v, id) { if (order.indexOf(id) < 0) order.push(id); });
        out += '<ol class="notes">' + order.map(function (id, i) { return '<li id="fn-' + (i + 1) + '">' + (defs.has(id) ? inline(defs.get(id), html) : "") + "</li>"; }).join("") + "</ol>";
      }
      return out;
    } finally {
      NOTES = null;
    }
  }

  var DROP = /^\s*(?::::(?:center|right|poem|dropcap)?|\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?|(?:\*[ \t]*){3,}|!\[[^\]\n]*\]\(img:[a-z0-9]{8,40}(?: +"[^"\n]*")?\))\s*$/;
  function plainMarks(text) {
    return String(text == null ? "" : text).replace(/\r\n?/g, "\n").split(new RegExp(FENCE.source)).map(function (seg, k) {
      if (k % 2) return trimNl(seg);
      return seg.split("\n").filter(function (l) { return !DROP.test(l); }).map(function (l) {
        var x = l.replace(/^(\s*)(?:>> |> |#{1,3} +|\[\^[A-Za-z0-9]{1,12}\]: +)/, "$1");
        if (/^\s*\|.*\|\s*$/.test(x)) x = cells(x).join(" | ");
        return inline(x, plain);
      }).join("\n");
    }).join("");
  }

  var api = { renderMarks: renderMarks, plainMarks: plainMarks };
  root.Marks = api;
})(typeof window !== "undefined" ? window : globalThis);
