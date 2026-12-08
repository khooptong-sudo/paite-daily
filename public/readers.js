// Graded readers (src/readers.ts): "Finished" ticks on the list, text size, sentence English and "I finished this"
// on a reading page. Reading progress stays on this phone (localStorage pd-read: { "<kind>:<id>": day }).
(() => {
  const get = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const set = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode: nothing is saved */ } };
  let done = {};
  try { done = JSON.parse(get("pd-read") || "{}") || {}; } catch { done = {}; }

  for (const a of document.querySelectorAll(".rd-card[data-k]")) {
    if (done[a.dataset.k]) a.querySelector(".rd-fin").hidden = false;
  }

  const text = document.getElementById("rd-text");
  if (text) {
    let step = Math.min(4, Math.max(0, parseInt(get("pd-read-size") || "1", 10) || 0));
    const apply = () => { text.style.fontSize = (1.1 + step * 0.2) + "rem"; };
    apply();
    document.getElementById("rd-minus").addEventListener("click", () => { step = Math.max(0, step - 1); set("pd-read-size", String(step)); apply(); });
    document.getElementById("rd-plus").addEventListener("click", () => { step = Math.min(4, step + 1); set("pd-read-size", String(step)); apply(); });
    text.addEventListener("click", (e) => {
      const b = e.target.closest && e.target.closest(".rd-en");
      if (!b) return;
      const open = b.getAttribute("aria-expanded") !== "true";
      b.setAttribute("aria-expanded", String(open));
      b.nextElementSibling.hidden = !open;
    });
  }

  const btn = document.getElementById("rd-done"), ok = document.getElementById("rd-ok");
  if (btn) {
    const say = () => { ok.textContent = "Marked as finished on this phone."; };
    if (done[btn.dataset.k]) say();
    btn.addEventListener("click", () => {
      done[btn.dataset.k] = new Date().toISOString().slice(0, 10);
      set("pd-read", JSON.stringify(done));
      say();
    });
  }
})();
