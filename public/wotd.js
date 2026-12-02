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
    document.getElementById("wotd-en").textContent = `${d.english} · ${d.type}`;
  } catch {
    // The search still works without today's word.
    for (const id of ["wotd-word", "wotd-en"]) document.getElementById(id).hidden = true;
  }
  box.hidden = false;
})();
