// A clickable panel in place of a dropdown: every choice is a pill you can see and press at once.
// Segmented.enhance(select) keeps the <select> as the value holder (hidden), so the page's own
// "change" handlers and select.value keep working; the panel follows it both ways.
// Keyboard: Tab to the chosen pill, arrow keys to move, the choice applies as you move (radio group).
(function () {
  "use strict";
  function enhance(sel) {
    if (!sel || sel.__seg) return sel && sel.__seg;
    const box = document.createElement("div");
    box.className = "seg-panel";
    box.setAttribute("role", "radiogroup");
    const name = sel.getAttribute("aria-label");
    if (name) box.setAttribute("aria-label", name);
    const btns = Array.from(sel.options).map(function (o) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "seg-opt";
      b.textContent = o.text;
      b.dataset.value = o.value;
      b.setAttribute("role", "radio");
      b.addEventListener("click", function () { choose(o.value, false); });
      return b;
    });
    function sync() {
      btns.forEach(function (b) {
        const on = b.dataset.value === sel.value;
        b.setAttribute("aria-checked", on ? "true" : "false");
        b.tabIndex = on ? 0 : -1;
      });
    }
    function choose(value, focus) {
      if (sel.value !== value) {
        sel.value = value;
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      }
      sync();
      if (focus) btns.forEach(function (b) { if (b.dataset.value === value) b.focus(); });
    }
    box.addEventListener("keydown", function (e) {
      const i = btns.findIndex(function (b) { return b.dataset.value === sel.value; });
      let j = -1;
      if (e.key === "ArrowRight" || e.key === "ArrowDown") j = (i + 1) % btns.length;
      else if (e.key === "ArrowLeft" || e.key === "ArrowUp") j = (i - 1 + btns.length) % btns.length;
      else if (e.key === "Home") j = 0;
      else if (e.key === "End") j = btns.length - 1;
      if (j < 0) return;
      e.preventDefault();
      choose(btns[j].dataset.value, true);
    });
    box.append.apply(box, btns);
    sel.after(box);
    sel.hidden = true;
    sel.addEventListener("change", sync);
    sync();
    sel.__seg = box;
    return box;
  }
  window.Segmented = { enhance: enhance };
})();
