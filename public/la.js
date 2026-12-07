// La Lehkhiak (src/songs.ts): the song list's search box, and tap-a-word on a song page
// (the first dictionary entry for the word, from /api/dictionary). Text is set with textContent only.
(() => {
  const q = document.getElementById("la-q");
  if (q) q.addEventListener("input", () => {
    const t = q.value.trim().toLowerCase();
    for (const li of document.querySelectorAll("#la-list li")) li.hidden = !!t && !li.dataset.q.includes(t);
  });

  const pop = document.getElementById("wp");
  if (!pop) return;
  let seq = 0;
  const show = (word, msg) => {
    pop.replaceChildren();
    const b = document.createElement("p"), m = document.createElement("p");
    b.style.fontWeight = "700"; b.lang = "pck"; b.textContent = word; m.textContent = msg;
    pop.append(b, m);
    pop.hidden = false;
  };
  async function look(span) {
    const word = span.textContent.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    if (!word) return;
    const mine = ++seq;
    show(word, "Looking…");
    let hit = null;
    try {
      const r = await fetch("/api/dictionary?q=" + encodeURIComponent(word));
      const d = r.ok ? await r.json() : { words: [] };
      hit = (d.words || []).find((w) => w.lang === "pck") || null;
    } catch { /* offline: say there is no entry */ }
    if (mine !== seq) return;
    show(word, hit && hit.senses && hit.senses.length ? hit.senses.slice(0, 3).map((s) => s.text).join("; ") : "No entry");
  }
  document.addEventListener("click", (e) => {
    const t = e.target.closest && e.target.closest(".tw");
    if (t) look(t); else if (!e.target.closest("#wp")) pop.hidden = true;
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") pop.hidden = true;
    else if ((e.key === "Enter" || e.key === " ") && e.target.classList && e.target.classList.contains("tw")) { e.preventDefault(); look(e.target); }
  });
})();
