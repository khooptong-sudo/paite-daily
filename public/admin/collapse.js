// Admin pages: every box (section.card with a heading) opens and closes from its heading, like the
// <details> boxes on the wiki page. Each box remembers being closed on this browser. Boxes that are
// <details> already fold on their own and are left alone; content added later by other scripts folds too.
(() => {
  const KEY = "pd:adminFolded";
  let closed;
  try { closed = new Set(JSON.parse(localStorage.getItem(KEY) || "[]")); } catch { closed = new Set(); }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify([...closed])); } catch { /* private mode: not remembered */ } };

  const css = document.createElement("style");
  css.textContent = `
.card .fold-btn{all:unset;box-sizing:border-box;display:flex!important;align-items:center;justify-content:space-between;gap:12px;width:100%!important;min-height:0!important;margin:0!important;padding:0!important;border:0!important;background:none!important;box-shadow:none!important;color:inherit!important;font:inherit!important;text-align:left;cursor:pointer;border-radius:6px}
.card .fold-btn::before{content:none!important;display:none!important}
.fold-btn:focus-visible{outline:2px solid currentColor;outline-offset:4px}
.fold-btn::after{content:"";width:10px;height:10px;border-right:2px solid currentColor;border-bottom:2px solid currentColor;transform:rotate(-135deg);transition:transform .2s;opacity:.7;flex:none;margin-right:4px}
.card.folded .fold-btn::after{transform:rotate(45deg)}
.card.folded > h2{margin-bottom:0}
.card.folded > :not(h2){display:none!important}
@media (prefers-reduced-motion:reduce){.fold-btn::after{transition:none}}`;
  document.head.append(css);

  const setup = () => {
    for (const box of document.querySelectorAll("section.card")) {
      const h = box.querySelector(":scope > h2");
      if (!h || h.querySelector(".fold-btn")) continue;
      const key = box.id || box.getAttribute("aria-labelledby") || h.textContent.trim().slice(0, 60);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "fold-btn";
      const label = document.createElement("span");
      label.append(...h.childNodes); // keeps the title and its <small> line as they were
      btn.append(label);
      h.append(btn);
      const show = (open) => { box.classList.toggle("folded", !open); btn.setAttribute("aria-expanded", String(open)); };
      show(!closed.has(key));
      btn.addEventListener("click", () => {
        const open = box.classList.contains("folded");
        show(open);
        if (open) closed.delete(key); else closed.add(key);
        save();
      });
    }
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", setup); else setup();
})();
