// Today in Paite: fills the three cards from /api/daily; share picture (sharecard.js), copy link, hear it.
(() => {
  const st = document.getElementById("dy-st");
  const say = (t) => { st.textContent = t; };
  const PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>';
  const STOP = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.5" y="6.5" width="11" height="11" rx="1.5"/></svg>';
  let audio = null, on = null;
  const stop = () => { if (audio) audio.pause(); if (on) { on.innerHTML = PLAY; on.setAttribute("aria-label", on.dataset.label); } audio = on = null; };
  const hear = (b, src) => {
    const again = b === on; stop(); if (again) return;
    audio = new Audio("/audio/" + src.replace(/^\/audio\//, "").split("/").map(encodeURIComponent).join("/")); on = b;
    b.innerHTML = STOP; b.setAttribute("aria-label", "Stop");
    audio.addEventListener("ended", stop); audio.addEventListener("error", stop); audio.play().catch(stop);
  };
  function fill(id, kind, item, date, english, extra, audio) {
    const sec = document.getElementById(id);
    if (!item) return;
    sec.querySelector(".dy-p").textContent = item.paite;
    sec.querySelector(".dy-e").textContent = english || "";
    sec.querySelector(".dy-x").textContent = extra || "";
    const p = sec.querySelector(".dy-play");
    if (audio) { p.dataset.label = `Hear “${item.paite}”`; p.setAttribute("aria-label", p.dataset.label); p.innerHTML = PLAY; p.hidden = false; p.addEventListener("click", () => hear(p, audio)); }
    sec.querySelector(".dy-share").addEventListener("click", async () => {
      say("Making the picture...");
      say(await window.pdShareCard.share(kind, { paite: item.paite, english: english || "", type: item.type, example: item.example }, date));
    });
    sec.querySelector(".dy-copy").addEventListener("click", async () => {
      const url = "https://paite.lamkalabs.com/daily#" + id;
      try { await navigator.clipboard.writeText(url); say("Link copied."); } catch (e) { say(url); }
    });
    sec.hidden = false;
  }
  const highlight = () => {
    const el = document.getElementById(location.hash.slice(1));
    document.querySelectorAll(".dy.hl").forEach((x) => x.classList.remove("hl"));
    if (el && el.classList.contains("dy") && !el.hidden) { el.classList.add("hl"); el.scrollIntoView(); }
  };
  fetch("/api/daily").then((r) => { if (!r.ok) throw new Error("daily"); return r.json(); }).then((d) => {
    const w = d.word;
    if (w) fill("word", "word", w, d.date, w.english, w.type, w.clip ? String(w.clip) : null);
    fill("saying", "saying", d.saying, d.date, d.saying && d.saying.english, "", null);
    fill("sentence", "sentence", d.sentence, d.date, d.sentence && d.sentence.english, "", d.sentence && d.sentence.audio);
    if (d.tip) {
      const t = d.tip, a = document.createElement("a");
      fill("tip", "tip", { paite: t.title }, d.date, t.examples.map((e) => `Write ${e.right}, not ${e.wrong}.`).join(" "), "", null);
      a.href = "/laigelhdan/" + t.slug; a.textContent = "Read the rule";
      document.querySelector("#tip .dy-x").append(a);
    }
    highlight();
  }).catch(() => { document.getElementById("dy-empty").hidden = false; });
  addEventListener("hashchange", highlight);
})();
