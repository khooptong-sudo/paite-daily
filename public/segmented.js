// Clickable panels in place of dropdowns: every choice is a pill you can see and press at once.
// Every <select> on a page that loads this file becomes a panel when it reads well as one: 2 to 6
// choices, each short. Longer lists stay dropdowns, as does the editor's own toolbar (.desk) and any
// select marked data-seg="off". The <select> stays in the page as the value holder (hidden), so the
// page's own code (select.value, "change" handlers) works unchanged; the panel follows it both ways,
// including values set from code and options added later.
// Keyboard: Tab to the chosen pill, arrow keys to move; the choice applies as you move (radio group).
(function () {
  "use strict";
  var MAX_OPTIONS = 6, MAX_LABEL = 28;
  var nativeValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");

  function suits(sel) {
    if (sel.__seg || sel.multiple || sel.dataset.seg === "off" || sel.closest(".desk, [data-seg='off']")) return false;
    var n = sel.options.length;
    if (n < 2 || n > MAX_OPTIONS) return false;
    for (var i = 0; i < n; i++) if ((sel.options[i].text || "").trim().length > MAX_LABEL) return false;
    return true;
  }

  function enhance(sel) {
    if (!sel || sel.__seg) return sel && sel.__seg;
    var box = document.createElement("div");
    box.className = "seg-panel";
    box.setAttribute("role", "radiogroup");
    var btns = [];
    function label() {
      var name = sel.getAttribute("aria-label") || (sel.labels && sel.labels[0] && sel.labels[0].textContent.trim()) || "";
      if (name) box.setAttribute("aria-label", name); else box.removeAttribute("aria-label");
    }
    function build() {
      btns = Array.prototype.map.call(sel.options, function (o) {
        var b = document.createElement("button");
        b.type = "button";
        b.className = "seg-opt";
        b.textContent = o.text;
        b.dataset.value = o.value;
        b.setAttribute("role", "radio");
        b.addEventListener("click", function () { choose(o.value, false); });
        return b;
      });
      box.replaceChildren.apply(box, btns);
      sync();
    }
    function sync() {
      var v = nativeValue.get.call(sel);
      btns.forEach(function (b) {
        var on = b.dataset.value === v;
        b.setAttribute("aria-checked", on ? "true" : "false");
        b.tabIndex = on ? 0 : -1;
        b.disabled = sel.disabled;
      });
      box.classList.toggle("is-disabled", sel.disabled);
    }
    function choose(value, focus) {
      if (sel.disabled) return;
      if (nativeValue.get.call(sel) !== value) {
        nativeValue.set.call(sel, value);
        sel.dispatchEvent(new Event("input", { bubbles: true }));
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      }
      sync();
      if (focus) btns.forEach(function (b) { if (b.dataset.value === value) b.focus(); });
    }
    box.addEventListener("keydown", function (e) {
      var v = nativeValue.get.call(sel);
      var i = btns.findIndex(function (b) { return b.dataset.value === v; });
      var j = -1;
      if (e.key === "ArrowRight" || e.key === "ArrowDown") j = (i + 1) % btns.length;
      else if (e.key === "ArrowLeft" || e.key === "ArrowUp") j = (i - 1 + btns.length) % btns.length;
      else if (e.key === "Home") j = 0;
      else if (e.key === "End") j = btns.length - 1;
      if (j < 0) return;
      e.preventDefault();
      choose(btns[j].dataset.value, true);
    });
    // A value set from code (select.value = "x") moves the panel too.
    Object.defineProperty(sel, "value", {
      configurable: true,
      get: function () { return nativeValue.get.call(sel); },
      set: function (v) { nativeValue.set.call(sel, v); sync(); },
    });
    sel.addEventListener("change", sync);
    sel.addEventListener("input", sync);
    // A form cleared after sending (form.reset()) sets the select back without any event.
    if (sel.form) sel.form.addEventListener("reset", function () { setTimeout(sync, 0); });
    new MutationObserver(build).observe(sel, { childList: true, subtree: true });
    new MutationObserver(sync).observe(sel, { attributes: true, attributeFilter: ["disabled"] });
    // A label pointing at the select ("for") now points at the first pill, so clicking it still lands somewhere sensible.
    if (sel.id) Array.prototype.forEach.call(document.querySelectorAll('label[for="' + sel.id + '"]'), function (l) { l.addEventListener("click", function (e) { e.preventDefault(); var on = box.querySelector('[aria-checked="true"]') || btns[0]; if (on) on.focus(); }); });
    sel.after(box);
    sel.hidden = true;
    sel.__seg = box;
    label();
    build();
    return box;
  }

  function scan(root) {
    if (!root || !root.querySelectorAll) return;
    if (root.tagName === "SELECT") { if (suits(root)) enhance(root); return; }
    Array.prototype.forEach.call(root.querySelectorAll("select"), function (s) { if (suits(s)) enhance(s); });
  }
  function start() {
    scan(document.body);
    new MutationObserver(function (ms) {
      ms.forEach(function (m) { m.addedNodes.forEach(function (n) { if (n.nodeType === 1) scan(n); }); });
    }).observe(document.body, { childList: true, subtree: true });
  }
  window.Segmented = { enhance: enhance, scan: scan };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
