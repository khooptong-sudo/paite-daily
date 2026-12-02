// Word of the Day: one dictionary word, the same for everyone all day; below it, a search of the whole
// dictionary (Paite or English, a word or a phrase) through /api/dictionary.
(async () => {
  const box = document.getElementById("wotd");
  try {
    const r = await fetch("/api/word-of-day");
    if (!r.ok) throw new Error("wotd");
    const d = await r.json();
    document.getElementById("wotd-word").textContent = d.paite;
    document.getElementById("wotd-en").textContent = `${d.english} · ${d.type}`;
  } catch {
    // The search still works without today's word.
    for (const id of ["wotd-word", "wotd-en"]) document.getElementById(id).hidden = true;
  }
  box.hidden = false;
})();

(() => {
  const form = document.getElementById("dict"), input = document.getElementById("dict-q");
  const list = document.getElementById("dict-list"), status = document.getElementById("dict-status");
  if (!form || !input) return;
  let timer = 0, seq = 0;
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };
  const count = (n, one, many) => (n === 1 ? `1 ${one}` : `${n} ${many}`);
  function show(q, results, sentences) {
    list.replaceChildren();
    if (!results.length && !sentences.length) { status.textContent = `Nothing found for “${q}”.`; return; }
    status.textContent = [results.length && count(results.length, "word", "words"), sentences.length && count(sentences.length, "sentence", "sentences")].filter(Boolean).join(" · ");
    // Verified sentences from the community: the word or phrase in use. A phrase shows them first,
    // a single word shows its dictionary entries first.
    const ex = [];
    if (sentences.length) {
      ex.push(el("li", "dict-group", "In community sentences"));
      for (const s of sentences) {
        const li = el("li", "dict-item dict-ex");
        li.append(el("p", "dict-paite", s.paite), el("p", "dict-en", s.english));
        ex.push(li);
      }
    }
    const phrase = /\s/.test(q);
    if (phrase) list.append(...ex);
    if (results.length && sentences.length) list.append(el("li", "dict-group", "In the dictionary"));
    for (const h of results) {
      const li = el("li", "dict-item");
      const top = el("p", "dict-paite", h.paite);
      const en = el("p", "dict-en", h.english);
      if (h.type) en.append(el("span", "dict-type", h.type));
      if (h.from === "glossary") en.append(el("span", "dict-tag", "community"));
      li.append(top, en);
      if (h.note) li.append(el("p", "dict-note", h.note));
      list.append(li);
    }
    if (!phrase) list.append(...ex);
  }
  async function search() {
    const q = input.value.trim();
    const me = ++seq;
    if (!q) { list.replaceChildren(); status.textContent = ""; return; }
    status.textContent = "Searching…";
    try {
      const r = await fetch(`/api/dictionary?q=${encodeURIComponent(q)}`);
      const d = await r.json();
      if (me === seq) show(q, d.results || [], d.sentences || []);
    } catch { if (me === seq) status.textContent = "The dictionary could not be reached. Try again."; }
  }
  input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(search, 220); });
  form.addEventListener("submit", (e) => { e.preventDefault(); clearTimeout(timer); search(); });
  input.addEventListener("keydown", (e) => { if (e.key === "Escape") { input.value = ""; search(); } });
})();
