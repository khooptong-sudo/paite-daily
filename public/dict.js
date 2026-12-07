// The dictionary search (src/dictionary.ts): on the Word of the Day card and on /dictionary.
// Results come as you type; Enter (or opening /dictionary?q=) also tells the server when nothing was found,
// so reviewers can see which words people look for. Each word links to its own page, /dictionary/<word>.
// When nothing is found, the add-word form (.dict-add) offers to send the word in (POST /api/word).
const DICT_PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="i-play" d="M8 5.5v13l11-6.5z"/><path class="i-stop" d="M7 7h10v10H7z"/></svg>';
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
    const li = el("li", w.clip ? "dict-item has-play" : "dict-item");
    const a = el("a", "dict-word");
    a.href = `/dictionary/${encodeURIComponent(w.slug)}`;
    const top = el("p", "dict-paite");
    if (w.clip) { const b = el("button", "dict-play dict-play-sm"); b.type = "button"; b.dataset.audio = w.clip; b.setAttribute("aria-label", `Hear “${w.head}”`); b.innerHTML = DICT_PLAY; li.append(b); }
    top.append(w.head);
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
  /** Marks where the search appears in each result (ignoring case), so the eye finds it at once. */
  function markAll(root, q) {
    const needle = q.trim().toLowerCase();
    if (needle.length < 2) return;
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentNode.closest(".dict-group, .dict-lang, .dict-tag, .dict-type, mark") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
    const nodes = [];
    while (walk.nextNode()) nodes.push(walk.currentNode);
    for (const n of nodes) {
      const t = n.nodeValue, low = t.toLowerCase();
      let at = low.indexOf(needle);
      if (at < 0) continue;
      const frag = document.createDocumentFragment();
      let from = 0;
      while (at >= 0) {
        frag.append(t.slice(from, at), el("mark", "dict-hit", t.slice(at, at + needle.length)));
        from = at + needle.length; at = low.indexOf(needle, from);
      }
      frag.append(t.slice(from));
      n.replaceWith(frag);
    }
  }

  // Recent searches, kept on this phone only: shown as chips while the box is empty.
  const RECENT = "dict:recent";
  const recentList = () => { try { const v = JSON.parse(localStorage.getItem(RECENT) || "[]"); return Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, 8) : []; } catch { return []; } };
  const remember = (q) => { try { localStorage.setItem(RECENT, JSON.stringify([q, ...recentList().filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, 8))); } catch { /* storage blocked */ } };
  const recentBox = el("div", "dict-recent");
  recentBox.hidden = true;
  status.before(recentBox);
  function showRecent() {
    const items = recentList();
    recentBox.replaceChildren();
    recentBox.hidden = !items.length || !!input.value.trim();
    if (recentBox.hidden) return;
    recentBox.append(el("span", "dict-recent-h", "Recent"));
    for (const r of items) {
      const b = el("button", "dict-chip", r); b.type = "button";
      b.addEventListener("click", () => { input.value = r; search(true); });
      recentBox.append(b);
    }
    const clear = el("button", "dict-chip dict-chip-x", "Clear"); clear.type = "button";
    clear.addEventListener("click", () => { try { localStorage.removeItem(RECENT); } catch { /* storage blocked */ } showRecent(); });
    recentBox.append(clear);
  }
  input.addEventListener("focus", showRecent);
  list.addEventListener("click", (e) => { if (e.target.closest("a.dict-word") && input.value.trim()) remember(input.value.trim()); });

  function show(q, words, sentences, englishLike, suggest) {
    list.replaceChildren();
    recentBox.hidden = true;
    if (add) offerAdd(q, !words.length, englishLike);
    if (!words.length && suggest && suggest.length) {
      const li = el("li", "dict-suggest", "Did you mean ");
      suggest.forEach((s, i) => { const a = el("a", null, s.head); a.href = `/dictionary/${encodeURIComponent(s.slug)}`; li.append(i ? ", " : "", a); });
      li.append("?");
      list.append(li);
    }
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
    markAll(list, q);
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
    if (!q) { list.replaceChildren(); status.textContent = ""; if (add) add.hidden = true; showRecent(); return; }
    status.textContent = "Searching…";
    if (navigator.onLine === false) return offline(q, me);
    try {
      const r = await fetch(`/api/dictionary?q=${encodeURIComponent(q)}${final ? "&final=1" : ""}`);
      const d = await r.json();
      if (me === seq) show(q, d.words || [], d.sentences || [], !!d.english, d.suggest || []);
      if (final) remember(q);
      keepList();
    } catch { if (!(await offline(q, me)) && me === seq) status.textContent = "The dictionary could not be reached. Try again."; }
  }

  // The whole word list, kept on this phone (cache "paite-dict", also filled by the service worker) so the
  // search still works with no signal. Fetched once, after the first online search; never on every page load.
  const DICT = "paite-dict", ALL = "/api/dictionary/all";
  let all = null, kept = false;
  const fold = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/['’‘`ʼ\-]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const slugOf = (s) => fold(s).replace(/ /g, "-");
  function keepList() {
    if (kept || !window.caches || (navigator.connection && navigator.connection.saveData)) return;
    kept = true;
    const go = async () => {
      try {
        const c = await caches.open(DICT);
        if (await c.match(ALL)) return;
        const r = await fetch(ALL);
        if (r.ok) await c.put(ALL, r.clone());
      } catch { kept = false; }
    };
    if (window.requestIdleCallback) requestIdleCallback(go, { timeout: 5000 }); else setTimeout(go, 3000);
  }
  async function stored() {
    if (all) return all;
    try {
      const hit = window.caches && (await (await caches.open(DICT)).match(ALL));
      if (!hit) return null;
      const rows = (await hit.json()).entries;
      all = rows.map((r) => ({ p: fold(r[0]), e: fold(r[1]), r }));
    } catch { return null; }
    return all;
  }
  /** Searches the saved list: Paite words starting with the search (exact first), English meanings with it as a whole word. */
  function localSearch(rows, raw) {
    const q = fold(raw.slice(0, 80));
    if (!q) return [];
    const got = new Map();
    for (const x of rows) {
      const rank = x.p === q ? 0 : x.p.startsWith(q) ? 1 : (" " + x.e + " ").includes(" " + q + " ") ? 2 : -1;
      if (rank < 0) continue;
      const key = fold(x.r[0]);
      let g = got.get(key);
      if (!g) got.set(key, g = { rank, w: { head: x.r[0], lang: "pck", slug: slugOf(x.r[0]), senses: [], from: "dictionary" } });
      else if (rank < g.rank) g.rank = rank;
      g.w.senses.push({ text: x.r[1], type: x.r[2] || null });
    }
    return [...got.values()].sort((a, b) => a.rank - b.rank || a.w.head.length - b.w.head.length).slice(0, 20).map((g) => g.w);
  }
  async function offline(q, me) {
    const rows = await stored();
    if (me !== seq) return true;
    if (!rows) { status.textContent = "You're offline. Search the dictionary once with signal and it will work offline next time."; return true; }
    if (add) add.hidden = true;
    show(q, localSearch(rows, q), [], false, null);
    status.textContent = "Offline: showing the saved dictionary" + " · " + status.textContent;
    return true;
  }
  window.paiteDictLocal = { fold, slugOf, localSearch };
  if (page) window.addEventListener("load", keepList);
  input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => search(false), 220); });
  form.addEventListener("submit", (e) => { e.preventDefault(); clearTimeout(timer); search(true); });
  input.addEventListener("keydown", (e) => { if (e.key === "Escape") { input.value = ""; search(false); } });
  // /dictionary?q=… arrives with its results drawn by the server: mark them, and remember the search.
  if (input.value.trim() && list.children.length) { markAll(list, input.value.trim()); remember(input.value.trim()); }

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
    audio = new Audio(`/audio/${b.dataset.audio.split("/").map(encodeURIComponent).join("/")}`);
    on = b; b.classList.add("playing"); b.setAttribute("aria-pressed", "true");
    audio.addEventListener("ended", stop);
    audio.addEventListener("error", () => { b.title = "This recording could not be played."; stop(); });
    audio.play().catch(stop);
  });
})();

// Sending to the contributor API needs a session (POST /api/session with a Turnstile check). The front page
// has one already (app.js, window.paiteApi); dictionary pages get their own, loading Turnstile only when needed.
const dictSend = (() => {
  let session = null;
  const store = { get(k) { try { return JSON.parse(localStorage.getItem("pd:" + k)); } catch { return null; } }, set(k, v) { try { localStorage.setItem("pd:" + k, JSON.stringify(v)); } catch { /* storage blocked */ } } };
  const phone = () => {
    let id = store.get("phone");
    if (!id) { id = crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2); store.set("phone", id); }
    return id;
  };
  let ready = null, widget = null, waiter = null;
  const loadTurnstile = () => ready || (ready = new Promise((res, rej) => {
    if (window.turnstile) return res();
    window.onTurnstileLoad = res;
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=onTurnstileLoad";
    s.async = true; s.onerror = () => { ready = null; rej(new Error("turnstile")); };
    document.head.append(s);
  }));
  const token = () => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("turnstile timeout")), 20000);
    waiter = { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } };
    loadTurnstile().then(() => {
      let box = document.getElementById("turnstile");
      if (!box) { box = document.createElement("div"); box.id = "turnstile"; document.body.append(box); }
      if (widget === null) widget = window.turnstile.render(box, { sitekey: document.documentElement.dataset.sitekey, appearance: "interaction-only", callback: (v) => waiter && waiter.resolve(v), "error-callback": () => waiter && waiter.reject(new Error("turnstile")) });
      else window.turnstile.reset(widget);
    }, (e) => waiter.reject(e));
  });
  const getSession = async () => {
    const r = await fetch("/api/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phoneId: phone(), turnstileToken: await token() }) });
    if (!r.ok) throw new Error("session");
    return (await r.json()).session;
  };
  // body: an object (sent as JSON) or a Blob (audio, sent as it is with its own headers).
  return async (path, body, retried = false, headers = {}) => {
    const raw = body instanceof Blob, payload = raw ? body : JSON.stringify(body);
    if (window.paiteApi) return window.paiteApi(path, { method: "POST", body: payload, headers });
    if (!session) session = await getSession();
    const r = await fetch(path, { method: "POST", headers: { ...(raw ? {} : { "content-type": "application/json" }), ...headers, "X-Session": session }, body: payload });
    if (r.status === 401 && !retried) { session = null; return dictSend(path, body, true, headers); }
    return r;
  };
})();
const dictName = () => { try { return JSON.parse(localStorage.getItem("pd:name") || '""') || ""; } catch { return ""; } };

// After a successful send: ask for a name while none is saved ("Not now" skips only this time), or thank the saved one
// with a way to change it. The front page has this card already (app.js, window.paiteAskName); the dictionary pages
// get the same card built here, with the same ids, so public/style.css styles both.
const dictAsk = (from) => {
  if (window.paiteAskName) return window.paiteAskName(from);
  const two = (pai, en) => (pai ? pai + " · " + en : en), who = dictName();
  let box = document.getElementById("ask-name");
  if (!box) {
    const el = (tag, props, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
    const text = two("Na min i tuang sak diam contributors list ah?", "Want your name on the Paite contributors list?");
    const input = el("input", { id: "name", maxLength: 60, autocomplete: "nickname", spellcheck: false, placeholder: "Your Name" });
    input.setAttribute("aria-label", text);
    const form = el("div", { id: "ask-form" }, el("p", { textContent: text }), input, el("div", { className: "actions" },
      el("button", { type: "button", className: "primary", id: "save-name", textContent: "Add My Name" }),
      el("button", { type: "button", id: "no-name", textContent: "Not now" })));
    const thanks = el("p", { id: "name-thanks", hidden: true }, el("span", { id: "thanks-line" }), " ", el("button", { type: "button", id: "change-name", textContent: "Change" }));
    box = el("div", { id: "ask-name", hidden: true }, form, thanks);
    box.querySelector("#save-name").addEventListener("click", async () => {
      const v = input.value.trim().slice(0, 60);
      box.hidden = true;
      if (!v) return;
      try { localStorage.setItem("pd:name", JSON.stringify(v)); } catch { /* storage blocked */ }
      try { await dictSend("/api/name", { name: v }); } catch { /* the name is kept on this phone and goes with the next send */ }
    });
    box.querySelector("#no-name").addEventListener("click", () => { box.hidden = true; });
    box.querySelector("#change-name").addEventListener("click", () => { input.value = dictName(); thanks.hidden = true; form.hidden = false; input.focus(); });
  }
  const host = from && from.closest("form, .dict-say");
  if (host && host.nextSibling !== box) host.after(box);
  else if (!box.isConnected) document.querySelector("main").append(box);
  box.querySelector("#ask-form").hidden = !!who;
  box.querySelector("#name-thanks").hidden = !who;
  if (who) box.querySelector("#thanks-line").textContent = "Kipak, " + who + ". Thank you, " + who + ".";
  box.hidden = false;
  box.scrollIntoView({ block: "nearest" });
};

// Suggesting a correction to an entry on a word page: a reviewer applies it, or not (POST /api/dictionary/fix).
document.querySelectorAll("form.dict-fixform").forEach((f) => {
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const say = f.querySelector(".dict-add-status"), btn = f.querySelector("button"), d = new FormData(f);
    const suggestion = String(d.get("suggestion") || "").trim();
    if (suggestion === f.querySelector("textarea").defaultValue.trim() && !String(d.get("note") || "").trim()) { say.textContent = "Change the meanings, or say what is wrong, first."; return; }
    btn.disabled = true; say.textContent = "Sending…";
    try {
      const r = await dictSend("/api/dictionary/fix", { entry: f.dataset.entry, suggestion, note: String(d.get("note") || "").trim(), name: dictName() });
      say.textContent = r.ok ? "Thank you. A reviewer will look at it." : r.status === 429 ? "That is a lot for one day. Try again tomorrow." : "It could not be sent. Try again.";
      if (r.ok) { btn.hidden = true; dictAsk(f); }
    } catch { say.textContent = "No connection. Try again."; }
    btn.disabled = false;
  });
});

// Sending a missing word in (any .dict-add form): it waits for a reviewer like any other new word.
document.querySelectorAll("form.dict-add").forEach((add) => {
  add.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = new FormData(add), say = add.querySelector(".dict-add-status"), btn = add.querySelector("button");
    const paite = String(f.get("paite") || "").trim(), english = String(f.get("english") || "").trim();
    if (!paite || !english) { say.textContent = "Write the word in both Paite and English."; return; }
    btn.disabled = true; say.textContent = "Sending…";
    try {
      const r = await dictSend("/api/word", { paite, english, note: String(f.get("note") || "").trim(), name: dictName() });
      if (r.ok) { say.textContent = "Thank you. A reviewer will check it, then it joins the word list."; add.reset(); dictAsk(add); }
      else say.textContent = r.status === 429 ? "Too many at once. Try again in a little while." : "It could not be sent. Try again.";
    } catch { say.textContent = "No connection. Try again."; }
    btn.disabled = false;
  });
});

// "Record this word" on a word page: the same recording steps as the sentences on the front page (public/hear.js),
// sent to POST /api/word-recordings. A reviewer listens before it goes live.
document.querySelectorAll(".dict-say").forEach((root) => {
  if (!window.MediaRecorder || !navigator.mediaDevices) { root.hidden = true; return; }
  const $ = (c) => root.querySelector(".dict-say-" + c), CONSENT = "CC-BY-4.0", MAX_MS = 20000;
  const type = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"].find((t) => MediaRecorder.isTypeSupported(t)) || "";
  let rec = null, chunks = [], blob = null, started = 0, ms = 0, timer = null;
  const say = (t) => { $("status").textContent = t; };
  const show = (state) => { $("rec").hidden = state === "recording" || state === "done"; $("stop").hidden = state !== "recording"; $("send").hidden = $("again").hidden = $("audio").hidden = state !== "done"; };
  try { $("ok").checked = JSON.parse(localStorage.getItem("pd:voiceConsent")) === CONSENT; } catch { /* storage blocked */ }
  $("ok").addEventListener("change", (e) => { try { localStorage.setItem("pd:voiceConsent", JSON.stringify(e.target.checked ? CONSENT : null)); } catch { /* storage blocked */ } });
  $("open").addEventListener("click", () => { $("box").hidden = !$("box").hidden; });
  $("rec").addEventListener("click", async () => {
    if (!$("ok").checked) { say("Tick the box first: your voice will be published under CC BY 4.0."); $("ok").focus(); return; }
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { say("The microphone is blocked. Allow it for this site, then try again."); return; }
    chunks = []; rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = () => {
      stream.getTracks().forEach((t) => t.stop()); clearTimeout(timer);
      ms = Date.now() - started; blob = new Blob(chunks, { type: (rec.mimeType || type || "audio/webm").split(";")[0] });
      $("audio").src = URL.createObjectURL(blob); $("send").disabled = false; show("done"); say("Listen back. Send it, or record again.");
    };
    rec.start(); started = Date.now(); show("recording"); say("Recording. Say the word, then tap Stop.");
    timer = setTimeout(() => rec.state === "recording" && rec.stop(), MAX_MS);
  });
  $("stop").addEventListener("click", () => rec && rec.state === "recording" && rec.stop());
  $("again").addEventListener("click", () => { blob = null; show("ready"); say(""); });
  $("send").addEventListener("click", async () => {
    if (!blob) return;
    $("send").disabled = true; say("Sending…");
    try {
      const r = await dictSend(`/api/word-recordings?slug=${encodeURIComponent(root.dataset.slug)}&word=${encodeURIComponent(root.dataset.word)}`, blob, false, { "content-type": blob.type, "X-Consent": CONSENT, "X-Duration": String(ms) });
      if (r.ok) { blob = null; show("ready"); $("rec").hidden = true; say("Thank you — a reviewer will listen before it goes live."); dictAsk(root); return; }
      say(r.status === 429 ? "Slow down a little, then send again." : "Could not send this clip. Record it again.");
    } catch { say("Could not send. Check your connection."); }
    $("send").disabled = false;
  });
});
