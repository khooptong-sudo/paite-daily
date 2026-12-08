// Word of the Day: one dictionary word, the same for everyone all day, linked to its dictionary page.
// The search under it is public/dict.js.
(async () => {
  const box = document.getElementById("wotd");
  try {
    const r = await fetch("/api/word-of-day");
    if (!r.ok) throw new Error("wotd");
    const d = await r.json();
    const word = document.getElementById("wotd-word");
    if (d.slug) { const a = document.createElement("a"); a.href = `/dictionary/${encodeURIComponent(d.slug)}`; a.textContent = d.paite; word.replaceChildren(a); }
    else word.textContent = d.paite;
    // Hear it: a recording of the word (or a sentence with it), played by the delegation in public/dict.js.
    if (d.clip) {
      const b = document.createElement("button");
      b.type = "button"; b.className = "dict-play dict-play-sm"; b.dataset.audio = d.clip; b.setAttribute("aria-label", `Hear “${d.paite}”`);
      b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="i-play" d="M8 5.5v13l11-6.5z"/><path class="i-stop" d="M7 7h10v10H7z"/></svg>';
      word.append(" ", b);
    }
    const sh = document.createElement("a"); sh.href = "/daily#word"; sh.className = "wotd-share"; sh.textContent = "Share"; word.append(" ", sh);
    const senses = Array.isArray(d.senses) ? d.senses : [];
    const en = document.getElementById("wotd-en");
    en.textContent = (senses[0] && senses[0].type) || d.type || "";
    en.hidden = !en.textContent;
    const ol = document.getElementById("wotd-senses");
    // The part of speech shows once, under the word; a sense repeats it only when it differs.
    let prev = en.textContent;
    ol.replaceChildren(...senses.map((s) => {
      const li = document.createElement("li");
      if (s.type && s.type !== prev) { const t = document.createElement("span"); t.className = "t"; t.textContent = s.type; li.append(t); }
      prev = s.type;
      li.append(` ${s.text}`);
      return li;
    }));
    ol.hidden = !senses.length;
    if (d.example) {
      document.getElementById("wotd-ex-pai").textContent = d.example.paite;
      document.getElementById("wotd-ex-en").textContent = `“${d.example.english}” · from the community`;
      document.getElementById("wotd-ex").hidden = false;
    }
  } catch {
    // The search still works without today's word.
    for (const id of ["wotd-word", "wotd-en", "wotd-senses", "wotd-ex"]) document.getElementById(id).hidden = true;
  }
  box.hidden = false;
})();
