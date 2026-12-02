// The dictionary search (src/dictionary.ts): on the Word of the Day card and on /dictionary.
// Results come as you type; Enter (or opening /dictionary?q=) also tells the server when nothing was found,
// so reviewers can see which words people look for. Each word links to its own page, /dictionary/<word>.
// When nothing is found, the add-word form (.dict-add) offers to send the word in (POST /api/word).
(() => {
  const form = document.getElementById("dict"), input = document.getElementById("dict-q");
  const list = document.getElementById("dict-list"), status = document.getElementById("dict-status");
  // The add-word form the search offers when nothing is found (on /dictionary); a word page's own form stays put.
  const add = document.querySelector(".dict-add[data-offer]");
  if (!form || !input || !list) return;
  const page = form.dataset.page === "1"; // the /dictionary page keeps the address in step with the search
  let timer = 0, seq = 0;
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };
  const count = (n, one, many) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

  function wordItem(w) {
    const li = el("li", "dict-item");
    const a = el("a", "dict-word");
    a.href = `/dictionary/${encodeURIComponent(w.slug)}`;
    const top = el("p", "dict-paite", w.head);
    top.append(el("span", "dict-lang", w.lang === "pck" ? "Paite" : "English"));
    if (w.from === "glossary") top.append(el("span", "dict-tag", "community"));
    a.append(top);
    const shown = w.senses.slice(0, 4);
    if (shown.length === 1) {
      const p = el("p", "dict-en", shown[0].text);
      if (shown[0].type) p.append(el("span", "dict-type", shown[0].type));
      a.append(p);
    } else {
      const ol = el("ol", "dict-senses");
      for (const s of shown) { const li2 = el("li", null, s.text); if (s.type) li2.append(el("span", "dict-type", s.type)); ol.append(li2); }
      a.append(ol);
      if (w.senses.length > shown.length) a.append(el("p", "dict-more", `${w.senses.length - shown.length} more meanings`));
    }
    if (w.note) a.append(el("p", "dict-note", w.note));
    li.append(a);
    return li;
  }
  function show(q, words, sentences, englishLike) {
    list.replaceChildren();
    if (add) offerAdd(q, !words.length, englishLike);
    if (!words.length && !sentences.length) { status.textContent = `Nothing found for “${q}”.`; return; }
    status.textContent = [words.length && count(words.length, "word", "words"), sentences.length && count(sentences.length, "sentence", "sentences")].filter(Boolean).join(" · ");
    // A phrase shows the community sentences first, a single word its dictionary entries first.
    const ex = [];
    if (sentences.length) {
      ex.push(el("li", "dict-group", "In community sentences"));
      for (const s of sentences) { const li = el("li", "dict-item dict-ex"); li.append(el("p", "dict-paite", s.paite), el("p", "dict-en", s.english)); ex.push(li); }
    }
    const phrase = /\s/.test(q);
    if (phrase) list.append(...ex);
    if (words.length && sentences.length) list.append(el("li", "dict-group", "In the dictionary"));
    for (const w of words) list.append(wordItem(w));
    if (!phrase) list.append(...ex);
  }
  /** The add-word form: shown when a search finds no word, with the search in the likelier field. */
  function offerAdd(q, show, english) {
    add.hidden = !show;
    if (!show) return;
    const p = add.querySelector("[name=paite]"), e = add.querySelector("[name=english]");
    add.querySelector(".dict-add-q").textContent = q;
    p.value = english ? "" : q; e.value = english ? q : "";
  }
  async function search(final) {
    const q = input.value.trim();
    const me = ++seq;
    if (page) history.replaceState(null, "", q ? `/dictionary?q=${encodeURIComponent(q)}` : "/dictionary");
    if (!q) { list.replaceChildren(); status.textContent = ""; if (add) add.hidden = true; return; }
    status.textContent = "Searching…";
    try {
      const r = await fetch(`/api/dictionary?q=${encodeURIComponent(q)}${final ? "&final=1" : ""}`);
      const d = await r.json();
      if (me === seq) show(q, d.words || [], d.sentences || [], !!d.english);
    } catch { if (me === seq) status.textContent = "The dictionary could not be reached. Try again."; }
  }
  input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => search(false), 220); });
  form.addEventListener("submit", (e) => { e.preventDefault(); clearTimeout(timer); search(true); });
  input.addEventListener("keydown", (e) => { if (e.key === "Escape") { input.value = ""; search(false); } });

})();

// Hear It Said on a word page: one recording plays at a time; pressing it again stops it.
(() => {
  let audio = null, on = null;
  const stop = () => { if (audio) audio.pause(); if (on) { on.classList.remove("playing"); on.setAttribute("aria-pressed", "false"); } audio = null; on = null; };
  document.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest(".dict-play[data-audio]");
    if (!b) return;
    const again = b === on;
    stop();
    if (again) return;
    audio = new Audio(`/audio/${encodeURIComponent(b.dataset.audio)}`);
    on = b; b.classList.add("playing"); b.setAttribute("aria-pressed", "true");
    audio.addEventListener("ended", stop);
    audio.addEventListener("error", () => { b.title = "This recording could not be played."; stop(); });
    audio.play().catch(stop);
  });
})();

// Sending a missing word in (any .dict-add form): it waits for a reviewer like any other new word.
document.querySelectorAll("form.dict-add").forEach((add) => {
  add.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = new FormData(add), say = add.querySelector(".dict-add-status"), btn = add.querySelector("button");
    const paite = String(f.get("paite") || "").trim(), english = String(f.get("english") || "").trim();
    if (!paite || !english) { say.textContent = "Write the word in both Paite and English."; return; }
    btn.disabled = true; say.textContent = "Sending…";
    try {
      let name = ""; try { name = JSON.parse(localStorage.getItem("name") || '""') || ""; } catch { /* no name kept */ }
      const r = await fetch("/api/word", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ paite, english, note: String(f.get("note") || "").trim(), name }) });
      if (r.ok) { say.textContent = "Thank you. A reviewer will check it, then it joins the word list."; add.reset(); }
      else say.textContent = r.status === 429 ? "Too many at once. Try again in a little while." : "It could not be sent. Try again.";
    } catch { say.textContent = "No connection. Try again."; }
    btn.disabled = false;
  });
});
