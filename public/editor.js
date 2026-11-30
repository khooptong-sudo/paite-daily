// Review editor: WhatsApp-style formatting for every field on the review and admin pages.
// The original textarea stays in the page as the value holder; this file only wraps it.
// data-editor: "rich" (default for textareas), "plain" (dataset fields), "off" (never touched).
(function () {
  "use strict";
  var Marks = window.Marks;
  var MAC = /Mac|iPhone|iPad/.test(navigator.platform || "");
  var MOD = MAC ? "⌘" : "Ctrl+";
  var ZW = /[​-‍⁠﻿]/g;
  var PREV_KEY = "editor.preview";
  var editors = [];

  function previewOn() { try { return localStorage.getItem(PREV_KEY) !== "0"; } catch (e) { return true; } }
  function setPreview(on) {
    try { localStorage.setItem(PREV_KEY, on ? "1" : "0"); } catch (e) { /* storage blocked */ }
    editors.forEach(function (ed) { ed.setPrev(on); });
  }

  function norm(t) {
    return String(t).replace(/\r\n?/g, "\n").replace(/ /g, " ").replace(ZW, "").replace(/\n{3,}/g, "\n\n");
  }
  function stripMarks(t) {
    if (Marks && Marks.plainMarks) return Marks.plainMarks(t);
    var prev;
    do { prev = t; t = t.replace(/([*_~`])(\S(?:[^\n]*?\S)?)\1/g, "$2"); } while (t !== prev);
    return t;
  }

  // ---- Insert text so Ctrl+Z works; fall back to setRangeText.
  function put(ta, start, end, text, selStart, selEnd) {
    var v = ta.value, want = v.slice(0, start) + text + v.slice(end), ok = false;
    ta.focus();
    ta.setSelectionRange(start, end);
    try { ok = document.execCommand("insertText", false, text); } catch (e) { ok = false; }
    if (!ok || ta.value !== want) {
      if (ta.value !== v) { ta.value = v; }
      ta.setRangeText(text, start, end, "end");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    }
    ta.setSelectionRange(selStart == null ? start + text.length : selStart, selEnd == null ? start + text.length : selEnd);
  }

  // ---- Inline markers
  function wrap(ta, markers) {
    var v = ta.value, s = ta.selectionStart, e = ta.selectionEnd, m, i;
    for (i = 0; i < markers.length; i++) {
      m = markers[i];
      if (v.slice(s - m.length, s) === m && v.slice(e, e + m.length) === m && s >= m.length) {
        return put(ta, s - m.length, e + m.length, v.slice(s, e), s - m.length, e - m.length);
      }
      var sel = v.slice(s, e);
      if (sel.length >= 2 * m.length && sel.indexOf(m) === 0 && sel.slice(-m.length) === m) {
        var inner = sel.slice(m.length, sel.length - m.length);
        return put(ta, s, e, inner, s, s + inner.length);
      }
    }
    m = markers[0];
    if (markers.length > 1 && v.slice(s, e).indexOf("\n") < 0) m = markers[1];
    // The closing marker must follow a non-space, so keep spaces outside.
    while (e > s && /\s/.test(v[e - 1])) e--;
    while (s < e && /\s/.test(v[s])) s++;
    var text = v.slice(s, e);
    if (!text) { s = e = ta.selectionStart; return put(ta, s, ta.selectionEnd, m + m, s + m.length, s + m.length); }
    put(ta, s, e, m + text + m, s + m.length, s + m.length + text.length);
  }

  // ---- Line prefixes
  var LIST = /^(?:[-*] |\d+\. )/;
  function lines(ta, kind) {
    var v = ta.value, s = ta.selectionStart, e = ta.selectionEnd;
    var ls = v.lastIndexOf("\n", s - 1) + 1;
    var e2 = e > s && v[e - 1] === "\n" ? e - 1 : e;
    var le = v.indexOf("\n", e2); if (le < 0) le = v.length;
    var rows = v.slice(ls, le).split("\n");
    var pick = [], i;
    for (i = 0; i < rows.length; i++) if (rows[i].trim()) pick.push(i);
    if (!pick.length) pick = [0];
    var re = kind === "quote" ? /^> / : kind === "ul" ? /^[-*] / : /^\d+\. /;
    var all = pick.every(function (k) { return re.test(rows[k]); });
    var n = 0;
    pick.forEach(function (k) {
      var row = rows[k];
      if (all) { rows[k] = row.replace(re, ""); return; }
      if (kind !== "quote") row = row.replace(LIST, "");
      n++;
      rows[k] = (kind === "quote" ? "> " : kind === "ul" ? "- " : n + ". ") + row;
    });
    var out = rows.join("\n");
    put(ta, ls, le, out, ls, ls + out.length);
  }

  function clear(ta) {
    var s = ta.selectionStart, e = ta.selectionEnd;
    if (s === e) { s = 0; e = ta.value.length; }
    var out = stripMarks(ta.value.slice(s, e));
    put(ta, s, e, out, s, s + out.length);
  }

  var ACTIONS = [
    { id: "bold", label: "Bold", key: "B", d: "M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z", run: function (ta) { wrap(ta, ["*"]); } },
    { id: "italic", label: "Italic", key: "I", d: "M19 4h-9M14 20H5M15 4 9 20", run: function (ta) { wrap(ta, ["_"]); } },
    { id: "strike", label: "Strikethrough", key: "Shift+X", d: "M4 12h16M7 7c0-1.700 1.800-3 5-3s4.500 1.200 5 2.500M17 16.500c0 1.700-2 3.500-5 3.500s-5-1-5-2.500", run: function (ta) { wrap(ta, ["~"]); } },
    { id: "mono", label: "Monospace", key: "E", d: "m8 7-5 5 5 5M16 7l5 5-5 5", run: function (ta) { wrap(ta, ["```", "`"]); } },
    { sep: true },
    { id: "ul", label: "Bullet list", d: "M9 6h11M9 12h11M9 18h11M4.500 6h.01M4.500 12h.01M4.500 18h.01", run: function (ta) { lines(ta, "ul"); } },
    { id: "ol", label: "Numbered list", d: "M10 6h10M10 12h10M10 18h10M4 5l1.500-1v5M3.500 14.500c.5-1 2.500-1 2.500.500 0 1.200-2.500 2-2.500 3h2.500", run: function (ta) { lines(ta, "ol"); } },
    { id: "quote", label: "Quote", d: "M4 5v14M9 8h11M9 12h11M9 16h7", run: function (ta) { lines(ta, "quote"); } },
    { sep: true },
    { id: "clear", label: "Clear formatting", d: "M5 6V4h14v2M12 4v9M9 13h6M4 20 20 4", run: clear }
  ];

  function svg(d) {
    var ns = "http://www.w3.org/2000/svg", s = document.createElementNS(ns, "svg"), p = document.createElementNS(ns, "path");
    s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("aria-hidden", "true"); s.setAttribute("focusable", "false");
    p.setAttribute("d", d); s.appendChild(p); return s;
  }
  function div(cls, tag) { var n = document.createElement(tag || "div"); n.className = cls; return n; }

  // ---- Paste: convert HTML from Docs, Word or web pages into markers.
  var FORMAT_TAG = /<(b|strong|i|em|s|del|strike|code|pre|li|blockquote)[\s>]/i;
  function wrapText(inner, m) {
    var lead = inner.match(/^\s*/)[0], trail = inner.match(/\s*$/)[0], core = inner.trim();
    return core ? lead + m + core + m + trail : inner;
  }
  function walk(node, inPre) {
    if (node.nodeType === 3) return inPre ? node.nodeValue : node.nodeValue.replace(/\s+/g, " ");
    if (node.nodeType !== 1) return "";
    var tag = node.tagName.toLowerCase();
    if (tag === "script" || tag === "style" || tag === "head" || tag === "title") return "";
    if (tag === "br") return "\n";
    if (tag === "pre") return "\n```\n" + node.textContent.replace(/\n$/, "") + "\n```\n";
    var kids = "", i;
    for (i = 0; i < node.childNodes.length; i++) kids += walk(node.childNodes[i], inPre);
    var st = node.style || {}, fw = st.fontWeight, normal = fw === "normal" || fw === "400";
    if (tag === "b" || tag === "strong") return normal ? kids : wrapText(kids, "*");
    if (tag === "i" || tag === "em") return wrapText(kids, "_");
    if (tag === "s" || tag === "del" || tag === "strike") return wrapText(kids, "~");
    if (tag === "code") return "`" + node.textContent + "`";
    if (tag === "span") {
      if (/line-through/.test(st.textDecoration || st.textDecorationLine || "")) kids = wrapText(kids, "~");
      if (st.fontStyle === "italic") kids = wrapText(kids, "_");
      if (fw === "bold" || +fw >= 600) kids = wrapText(kids, "*");
      return kids;
    }
    if (tag === "li") {
      var par = node.parentNode, n = 1, sib = node;
      while ((sib = sib.previousElementSibling)) if (sib.tagName === "LI") n++;
      // One line per item; the list (ul/ol) adds the blank line around the whole list.
      return (par && par.tagName === "OL" ? n + ". " : "- ") + kids.trim().replace(/\s*\n\s*/g, " ") + "\n";
    }
    if (tag === "blockquote") return "\n" + kids.trim().split("\n").map(function (l) { return "> " + l; }).join("\n") + "\n";
    if (/^h[1-6]$/.test(tag)) return "\n" + wrapText(kids.trim(), "*") + "\n";
    if (/^(p|div|ul|ol|tr|table)$/.test(tag)) return "\n" + kids + "\n";
    return kids;
  }
  function fromHtml(html) {
    var doc = new DOMParser().parseFromString(html, "text/html");
    return norm(walk(doc.body, false)).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").replace(/^\n+|\n+$/g, "");
  }
  // Text to insert for a paste event, or null to let the browser handle it.
  function pasted(ev, plain) {
    var cd = ev.clipboardData;
    if (!cd) return null;
    var text = cd.getData("text/plain"), html = plain ? "" : cd.getData("text/html");
    if (html && FORMAT_TAG.test(html)) text = fromHtml(html);
    else text = norm(text);
    return plain ? stripMarks(text) : text;
  }

  // ---- Plain fields (dataset): strip markers on paste, say so.
  function plainField(el) {
    var hint = null;
    el.addEventListener("paste", function (ev) {
      var text = pasted(ev, true);
      if (text == null) return;
      ev.preventDefault();
      if (el.tagName === "INPUT") text = text.replace(/\s*\n\s*/g, " ");
      var s = el.selectionStart, e = el.selectionEnd;
      if (el.tagName === "TEXTAREA") put(el, s, e, text);
      else {
        el.focus();
        var ok = false; try { ok = document.execCommand("insertText", false, text); } catch (x) { ok = false; }
        if (!ok) { el.setRangeText(text, s, e, "end"); el.dispatchEvent(new Event("input", { bubbles: true })); }
      }
      if (!hint) {
        hint = div("ed-hint", "p");
        hint.textContent = "Plain text only: this goes into the dataset.";
        el.parentNode.insertBefore(hint, el.nextSibling);
      }
    });
  }

  // ---- Rich editor
  function rich(ta) {
    var root = div("ed"), bar = div("ed-bar"), main = div("ed-main"), foot = div("ed-foot");
    var prev = null, body = null, count = document.createElement("span"), toggle = null;
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", "Text formatting");
    bar.setAttribute("aria-controls", ta.id || "");
    if (!ta.id) bar.removeAttribute("aria-controls");

    var btns = [];
    ACTIONS.forEach(function (a) {
      if (a.sep) { bar.appendChild(div("ed-sep")); return; }
      var b = document.createElement("button");
      var tip = a.label + (a.key ? " (" + MOD + (MAC && /^Shift\+/.test(a.key) ? "⇧" + a.key.slice(6) : a.key) + ")" : "");
      b.type = "button"; b.setAttribute("aria-label", a.label); b.title = tip; b.tabIndex = btns.length ? -1 : 0;
      b.appendChild(svg(a.d));
      b.addEventListener("mousedown", function (ev) { ev.preventDefault(); });
      b.addEventListener("click", function () { a.run(ta); ta.focus(); });
      bar.appendChild(b); btns.push(b);
    });
    bar.addEventListener("keydown", function (ev) {
      var i = btns.indexOf(document.activeElement);
      if (i < 0) return;
      var n = ev.key === "ArrowRight" || ev.key === "ArrowDown" ? (i + 1) % btns.length
        : ev.key === "ArrowLeft" || ev.key === "ArrowUp" ? (i + btns.length - 1) % btns.length
        : ev.key === "Home" ? 0 : ev.key === "End" ? btns.length - 1 : -1;
      if (n < 0) return;
      ev.preventDefault();
      btns.forEach(function (b, k) { b.tabIndex = k === n ? 0 : -1; });
      btns[n].focus();
    });

    ta.parentNode.insertBefore(root, ta);
    ta.classList.add("ed-ta");
    main.appendChild(ta);
    if (Marks && Marks.renderMarks) {
      prev = div("ed-prev"); body = div("ed-prev-body md");
      var h = div("ed-prev-h", "h4"); h.textContent = "Preview";
      body.setAttribute("aria-live", "off");
      prev.append(h, body); main.appendChild(prev);
      toggle = document.createElement("button");
      toggle.type = "button";
      toggle.addEventListener("click", function () { setPreview(root.dataset.prev !== "1"); });
    }
    foot.appendChild(count);
    if (toggle) foot.appendChild(toggle);
    root.append(bar, main, foot);

    var queued = false, lastW = 0;
    function grow() {
      if (!ta.offsetWidth) return;
      ta.style.height = "auto";
      var cap = window.innerHeight * 0.7;
      ta.style.height = Math.min(ta.scrollHeight, cap) + "px";
      lastW = ta.offsetWidth;
    }
    function refresh() {
      queued = false;
      var v = ta.value, words = v.trim() ? v.trim().split(/\s+/).length : 0, max = ta.maxLength;
      count.textContent = max > 0 ? v.length + " / " + max : words + (words === 1 ? " word" : " words") + " · " + v.length + " characters";
      // Marks.renderMarks escapes all text before it adds any tag, so this innerHTML is safe.
      if (body && root.dataset.prev === "1") body.innerHTML = Marks.renderMarks(v, { block: true });
      grow();
    }
    function queue() { if (!queued) { queued = true; requestAnimationFrame(refresh); } }

    var ed = {
      setPrev: function (on) {
        root.dataset.prev = on ? "1" : "0";
        if (toggle) { toggle.textContent = on ? "Hide Preview" : "Show Preview"; toggle.setAttribute("aria-pressed", String(on)); }
        refresh();
      }
    };
    editors.push(ed);
    ed.setPrev(previewOn());

    ta.addEventListener("input", queue);
    // Pages set .value from code; keep the preview and counts in step.
    var d = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
    Object.defineProperty(ta, "value", { configurable: true, get: function () { return d.get.call(this); }, set: function (x) { d.set.call(this, x); queue(); } });
    if (window.ResizeObserver) new ResizeObserver(function () { if (ta.offsetWidth !== lastW) grow(); }).observe(ta);

    ta.addEventListener("keydown", function (ev) {
      if (!(ev.ctrlKey || ev.metaKey) || ev.altKey) return;
      var k = ev.key.toLowerCase(), act = null;
      if (!ev.shiftKey && k === "b") act = ACTIONS[0];
      else if (!ev.shiftKey && k === "i") act = ACTIONS[1];
      else if (ev.shiftKey && k === "x") act = ACTIONS[2];
      else if (!ev.shiftKey && k === "e") act = ACTIONS[3];
      if (!act) return;
      ev.preventDefault(); act.run(ta);
    });
    ta.addEventListener("paste", function (ev) {
      var text = pasted(ev, false);
      if (text == null) return;
      ev.preventDefault();
      put(ta, ta.selectionStart, ta.selectionEnd, text);
    });
  }

  var TEXT_TYPES = /^(|text|search|email|url|tel|number)$/;
  function enhance(el) {
    if (el.__ed) return;
    var mode = el.dataset.editor;
    if (mode === "off" || mode === "desk") return; // "desk": long-form fields, mounted by /vendor/desk.js
    var isTa = el.tagName === "TEXTAREA";
    if (!isTa && !(el.tagName === "INPUT" && TEXT_TYPES.test(el.getAttribute("type") || ""))) return;
    el.__ed = true;
    if (isTa && mode !== "plain" && mode !== "off") { rich(el); return; }
    el.classList.add("ed-input");
    if (mode === "plain") plainField(el);
  }
  function scan(root) {
    if (root.nodeType !== 1) return;
    if (root.matches("textarea, input")) enhance(root);
    var all = root.querySelectorAll("textarea, input");
    for (var i = 0; i < all.length; i++) enhance(all[i]);
  }
  function start() {
    scan(document.body);
    new MutationObserver(function (list) {
      list.forEach(function (m) { m.addedNodes.forEach(scan); });
    }).observe(document.body, { childList: true, subtree: true });
  }
  if (document.body) start(); else document.addEventListener("DOMContentLoaded", start);
})();
