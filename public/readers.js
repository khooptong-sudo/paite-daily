// Graded readers (src/readers.ts): ticks, "N of M read" and "Next" on the list; text size, sentence English, read-along
// (oral recordings only), the word quiz and "I finished this" on a reading page. Progress stays on this phone
// (localStorage pd-read: { "<kind>:<id>": day }, pd-read-best: { "<kind>:<id>": score }) and, when signed in, on the account too.
(() => {
  const get = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const set = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode: nothing is saved */ } };
  const load = (k) => { try { const o = JSON.parse(get(k) || "{}"); return o && typeof o === "object" ? o : {}; } catch { return {}; } };
  const done = load("pd-read"), best = load("pd-read-best");
  const save = () => { set("pd-read", JSON.stringify(done)); set("pd-read-best", JSON.stringify(best)); };

  // Signed in: fetch the account list, send what only this phone knows (once; the next visit finds nothing new), keep both.
  async function account() {
    let list;
    try { const r = await fetch("/api/read/progress", { credentials: "same-origin" }); if (!r.ok) return false; list = (await r.json()).items || []; } catch { return false; }
    const theirs = new Map(list.map((i) => [i.kind + ":" + i.refId, i.score]));
    const send = [];
    for (const k of Object.keys(done)) {
      const [kind, id] = k.split(":"), s = best[k] ?? null, t = theirs.get(k);
      if (!theirs.has(k) || (s !== null && (t === null || s > t))) send.push({ kind, refId: Number(id), score: s });
    }
    for (const [k, s] of theirs) { if (!done[k]) done[k] = new Date().toISOString().slice(0, 10); if (s !== null && !(best[k] >= s)) best[k] = s; }
    save();
    if (send.length) { try { await fetch("/api/read/progress", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ items: send.slice(0, 500) }) }); } catch { /* next visit */ } }
    return true;
  }
  async function record(key, score) {
    const first = !done[key];
    if (first) done[key] = new Date().toISOString().slice(0, 10);
    if (score !== undefined && !(best[key] >= score)) best[key] = score;
    if (!first && score === undefined) return;
    save();
    const [kind, id] = key.split(":");
    try { await fetch("/api/read/progress", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind, refId: Number(id), score: score === undefined ? null : score }) }); } catch { /* signed out or offline: the phone keeps it */ }
  }

  // ---- the list ----
  const cards = [...document.querySelectorAll(".rd-card[data-k]")];
  function paintList() {
    for (const a of cards) a.querySelector(".rd-fin").hidden = !done[a.dataset.k];
    for (const sec of document.querySelectorAll(".rd-sec[data-lv]")) {
      const mine = [...sec.querySelectorAll(".rd-card[data-k]")], n = mine.filter((a) => done[a.dataset.k]).length, p = sec.querySelector(".rd-count");
      if (p) { p.hidden = !mine.length || !n; p.textContent = n + " of " + mine.length + " read"; }
    }
    const next = document.getElementById("rd-next");
    if (!next || !Object.keys(done).length) return;
    const by = {};
    for (const sec of document.querySelectorAll(".rd-sec[data-lv]")) by[sec.dataset.lv] = [...sec.querySelectorAll(".rd-card[data-k]")];
    const read = (lv) => (by[lv] || []).filter((a) => done[a.dataset.k]).length;
    for (const lv of [1, 2, 3]) {
      if (lv > 1 && read(lv - 1) < 3) break;
      const a = (by[lv] || []).find((c) => !done[c.dataset.k]);
      if (!a) continue;
      next.replaceChildren("Next: ");
      const l = document.createElement("a"); l.className = "rd-link"; l.href = a.href; l.textContent = a.querySelector("[data-t]").textContent;
      next.append(l); next.hidden = false;
      return;
    }
  }
  if (cards.length) { paintList(); account().then((ok) => { if (ok) paintList(); }); }

  // ---- a reading page ----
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

  const btn = document.getElementById("rd-done"), ok = document.getElementById("rd-ok"), quiz = document.getElementById("rd-quiz");
  const key = btn && btn.dataset.k;
  if (btn) {
    const say = () => { ok.textContent = "Marked as finished."; };
    if (done[key]) say();
    btn.addEventListener("click", () => { record(key); say(); });
    // Reaching the end of the page counts as finished.
    if ("IntersectionObserver" in window) {
      const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); record(key); say(); } });
      io.observe(quiz || document.querySelector(".rd-end"));
    }
    account();
  }

  // ---- word quiz ----
  if (quiz) {
    const qs = [...quiz.querySelectorAll(".rd-q")], score = document.getElementById("rd-score"), again = document.getElementById("rd-again");
    let right = 0, answered = 0;
    const reset = () => {
      right = 0; answered = 0; score.textContent = ""; again.hidden = true;
      for (const q of qs) for (const o of q.querySelectorAll(".rd-opt")) { o.disabled = false; o.className = "rd-opt"; o.textContent = o.dataset.t || o.textContent; delete o.dataset.t; }
    };
    for (const q of qs) q.addEventListener("click", (e) => {
      const o = e.target.closest(".rd-opt");
      if (!o || o.disabled) return;
      const opts = [...q.querySelectorAll(".rd-opt")], good = opts[Number(q.dataset.a)];
      for (const x of opts) x.disabled = true;
      good.classList.add("rd-right"); good.dataset.t = good.textContent; good.textContent = "✓ " + good.textContent;
      if (o === good) right++; else { o.classList.add("rd-wrong"); }
      if (++answered === qs.length) {
        score.textContent = right + " of " + qs.length; again.hidden = false;
        record(key, right);
      }
    });
    again.addEventListener("click", reset);
  }

  // ---- read-along (oral recordings with a real recording per part) ----
  const box = document.getElementById("rd-audio");
  if (box) {
    const au = document.getElementById("rd-au"), play = document.getElementById("rd-play"), prog = document.getElementById("rd-prog");
    const parts = JSON.parse(box.dataset.parts), id = box.dataset.id;
    const total = parts.reduce((s, p) => s + p.ms, 0) || 1;
    const segs = new Map([...document.querySelectorAll(".rd-seg")].map((s) => [Number(s.dataset.n), s]));
    const calm = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
    let at = 0, rate = 1;
    const mark = () => {
      for (const s of segs.values()) s.classList.remove("rd-now");
      const s = segs.get(parts[at].n);
      if (s) { s.classList.add("rd-now"); if (!calm) s.scrollIntoView({ block: "center", behavior: "smooth" }); }
    };
    const load = (i, go) => {
      at = i; au.src = "/audio/oral/" + id + "/" + parts[i].n; au.playbackRate = rate; mark();
      if (go) au.play().catch(() => {});
    };
    const label = () => { const p = !au.paused; play.textContent = p ? "Pause" : "Play"; play.setAttribute("aria-label", play.textContent); };
    play.addEventListener("click", () => { if (au.paused) { au.playbackRate = rate; au.play().catch(() => {}); mark(); } else au.pause(); });
    au.addEventListener("play", label); au.addEventListener("pause", label);
    au.addEventListener("ended", () => { if (at + 1 < parts.length) load(at + 1, true); else { label(); load(0, false); } });
    au.addEventListener("timeupdate", () => {
      const before = parts.slice(0, at).reduce((s, p) => s + p.ms, 0), pct = Math.min(100, Math.round((before + au.currentTime * 1000) / total * 100));
      prog.firstElementChild.style.width = pct + "%"; prog.setAttribute("aria-valuenow", String(pct));
    });
    for (const b of box.querySelectorAll(".rd-speed")) b.addEventListener("click", () => {
      rate = Number(b.dataset.s); au.playbackRate = rate;
      for (const x of box.querySelectorAll(".rd-speed")) x.setAttribute("aria-pressed", String(x === b));
    });
    // Tapping a part (not a word or an EN button) plays it from its start.
    for (const [n, s] of segs) s.addEventListener("click", (e) => {
      if (e.target.closest(".tw, .rd-en")) return;
      const i = parts.findIndex((p) => p.n === n);
      if (i >= 0) load(i, true);
    });
  }
})();
