// Front-page chat demo. Every Paite line comes back from the API, which answers
// only out of reviewed pairs; this file never composes Paite of its own.
(() => {
  const S = window.STRINGS || {};
  const t = (k) => (S[k] ? S[k].pai || S[k].en : "");
  const $ = (id) => document.getElementById(id);
  const card = $("chat");
  if (!card) return;
  const chips = $("chat-chips");
  const thread = $("chat-thread");
  const note = $("chat-note");
  const form = $("chat-form");
  const input = $("chat-q");
  const chatBox = $("chat-box");
  if (!chatBox) return;
  const store = {
    get(k, d) { try { const v = localStorage.getItem("pd:" + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem("pd:" + k, JSON.stringify(v)); } catch {} },
  };

  let scenes = [];

  input.placeholder = t("chatPlaceholder") || "Type an English line…";

  function draw(i) {
    thread.replaceChildren(
      ...scenes[i].turns.map((turn) => {
        const row = document.createElement("div");
        row.className = "turn " + turn.side;
        const who = document.createElement("span");
        who.className = "who";
        who.textContent = turn.side === "me" ? "You" : "Lianpu";
        const bub = document.createElement("div");
        bub.className = "bub";
        const pai = document.createElement("div");
        pai.className = "pai";
        pai.textContent = turn.paite; pai.lang = "pck";
        const eng = document.createElement("div");
        eng.className = "eng";
        eng.textContent = turn.english;
        bub.append(pai, eng);
        if (turn.audio) pai.append(play(turn.audio));
        row.append(who, bub);
        return row;
      }),
    );
    [...chips.children].forEach((c, k) => c.setAttribute("aria-pressed", String(k === i)));
  }

  fetch("/api/chat/scenes")
    .then((r) => (r.ok ? r.json() : { scenes: [] }))
    .then((d) => {
      scenes = (d.scenes || []).filter((s) => s.turns && s.turns.length);
      // Nothing reviewed yet: no demo rather than an empty shell.
      if (!scenes.length) { card.hidden = true; return; }
      chips.replaceChildren(
        ...scenes.map((s, i) => {
          const b = document.createElement("button");
          b.type = "button";
          b.className = "chip";
          b.textContent = s.label;
          b.setAttribute("aria-pressed", String(i === 0));
          b.addEventListener("click", () => draw(i));
          return b;
        }),
      );
      draw(0);
    })
    .catch(() => { /* the greeting still greets; chips stay empty */ });

  // Folded to its greeting by default: the demo is a tour, not the page. Once a
  // visitor opens it, their choice is remembered.
  chatBox.open = store.get("chatOpen", false);
  chatBox.addEventListener("toggle", () => store.set("chatOpen", chatBox.open));

  // A line a contributor has read aloud, and a reviewer accepted, gets a play button.
  let voice = null;
  function play(id) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "play"; b.lang = "en"; b.textContent = "▶"; b.setAttribute("aria-label", "Hear it read aloud");
    b.addEventListener("click", () => {
      if (voice && !voice.paused && voice.dataset.id === String(id)) { voice.pause(); return; }
      if (voice) voice.pause();
      voice = new Audio(`/audio/${id}`); voice.dataset.id = id;
      document.querySelectorAll(".play.on").forEach((x) => { x.classList.remove("on"); x.textContent = "▶"; });
      b.classList.add("on"); b.textContent = "❚❚";
      const done = () => { b.classList.remove("on"); b.textContent = "▶"; };
      voice.addEventListener("ended", done); voice.addEventListener("pause", done);
      voice.play().catch(done);
      if (window.pdTrack) window.pdTrack("play");
    });
    return b;
  }

  function say(match) {
    const box = document.createElement("div");
    box.className = "answer";
    const pai = document.createElement("div");
    pai.className = "pai";
    pai.textContent = match.paite;
    const eng = document.createElement("div");
    eng.className = "eng";
    eng.textContent = match.english + " · " + t("chatFromCorpus");
    box.append(pai, eng);
    if (match.audio) pai.append(play(match.audio));
    note.replaceChildren(box);
  }

  function miss(text) {
    note.replaceChildren(document.createTextNode(t("chatMiss") + " "));
    const b = document.createElement("button");
    b.type = "button";
    b.className = "want";
    b.textContent = t("chatWant");
    b.addEventListener("click", () => {
      b.disabled = true;
      b.textContent = "…";
      fetch("/api/chat/want", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ q: text }) })
        .then((r) => { b.textContent = r.ok ? t("chatWanted") : t("chatWant"); b.disabled = r.ok; })
        .catch(() => { b.textContent = t("chatWant"); b.disabled = false; });
    });
    note.append(b);
  }

  // Tongdot | Tongsan: ask mode. Answers come from the checked ask engine; nothing here composes text.
  const modes = $("chat-modes");
  const submitBtn = form.querySelector("button[type=submit]");
  let mode = "line", askUrl = "", flagUrl = "";
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };

  const how = el("a", "ask-who", t("askHow"));
  how.href = "/wiki/how";
  how.hidden = true;
  note.after(how);

  function setMode(m) {
    mode = m;
    [...modes.querySelectorAll("[data-mode]")].forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === m)));
    if (m === "ask") {
      input.maxLength = 300;
      input.placeholder = t("askPlaceholder");
      submitBtn.textContent = t("askButton");
      note.textContent = t("askNote");
      how.hidden = false;
    } else {
      input.maxLength = 300;
      input.placeholder = t("chatPlaceholder") || "Type an English line…";
      submitBtn.textContent = t("chatAsk");
      note.textContent = t("chatNote");
      how.hidden = true;
    }
    store.set("chatMode", m);
  }

  fetch("/api/ask/mode", { credentials: "same-origin" })
    .then((r) => (r.ok ? r.json() : { mode: null }))
    .then((d) => {
      if (d.mode !== "public" && d.mode !== "review") return;
      const review = d.mode === "review";
      askUrl = review ? "/review/api/ask" : "/api/ask";
      flagUrl = review ? "/review/api/ask/flag" : "/api/ask/flag";
      modes.querySelectorAll("[data-mode]").forEach((b) => {
        b.textContent = b.dataset.mode === "ask" ? t("askMode") : t("askModeLine");
        b.addEventListener("click", () => setMode(b.dataset.mode));
      });
      if (review) modes.after(el("p", "ask-who", t("askReviewers")));
      modes.hidden = false;
      if (store.get("chatMode", "line") === "ask") setMode("ask");
    })
    .catch(() => { /* stays as it is today */ });

  const answerCard = (a) => window.pdAnswerCard(a, { t, flagUrl });

  // AI conversation: /api/converse. Anything but a real reply returns false and the old paths run.
  const convo = el("div", "thread convo");
  convo.setAttribute("aria-live", "polite");
  thread.after(convo);
  const leftEl = el("p", "chat-left");
  leftEl.hidden = true;
  note.after(leftEl);
  let hist = [];
  try { const h = JSON.parse(sessionStorage.getItem("pd:chatHist") || "[]"); if (Array.isArray(h)) hist = h.slice(-8); } catch {}
  const saveHist = () => { try { sessionStorage.setItem("pd:chatHist", JSON.stringify(hist)); } catch {} };
  const post = (url, body) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin" });

  function turn(side, who) {
    const row = el("div", "turn " + side);
    const bub = el("div", "bub");
    row.append(el("span", "who", who), bub);
    convo.append(row);
    return bub;
  }

  function correctForm(replyId, idx, part, btn) {
    const f = el("form", "fix-form");
    const field = (label, val, rows) => {
      const l = el("label", "", label), ta = el("textarea");
      ta.rows = rows; ta.maxLength = 300; ta.value = val;
      l.append(ta);
      return [l, ta];
    };
    const [l1, pa] = field(t("chatCorrectPaite"), part.text, 2);
    pa.lang = "pck"; pa.required = true;
    const [l2, en] = field(t("chatCorrectEn"), part.en || "", 2);
    const [l3, nt] = field(t("chatCorrectNote"), "", 2);
    const send = el("button", "", t("chatCorrectSend"));
    send.type = "submit";
    const msg = el("p", "chat-left");
    f.append(l1, l2, l3, send, msg);
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      send.disabled = true;
      try {
        const r = await post("/api/converse/correct", { replyId, partIndex: idx, paite: pa.value.trim(), en: en.value.trim() || undefined, note: nt.value.trim() || undefined });
        const d = r.ok ? await r.json() : null;
        if (!d || !d.ok) throw new Error();
        f.replaceChildren(el("p", "chat-left", t(d.queued === "held" ? "chatCorrectHeld" : "chatCorrectThanks")));
        btn.hidden = true;
      } catch {
        msg.textContent = t("chatCorrectErr");
        send.disabled = false;
      }
    });
    return f;
  }

  function showReply(d) {
    const bub = turn("they", t("chatAiName"));
    (d.parts || []).forEach((p, i) => {
      if (p.type === "pai" && p.text) {
        const pai = el("div", "pai", p.text);
        pai.lang = "pck";
        bub.append(pai);
        if (p.en) bub.append(el("div", "eng", p.en));
        bub.append(p.verified ? el("span", "badge ok", t("chatVerified")) : el("span", "badge warn", t("chatUnchecked")));
        if (d.replyId) {
          const b = el("button", "fix", t("chatCorrect"));
          b.type = "button";
          b.setAttribute("aria-expanded", "false");
          let formEl = null;
          b.addEventListener("click", () => {
            if (formEl) { formEl.remove(); formEl = null; b.setAttribute("aria-expanded", "false"); return; }
            formEl = correctForm(d.replyId, i, p, b);
            b.after(formEl);
            b.setAttribute("aria-expanded", "true");
            formEl.querySelector("textarea").focus();
          });
          bub.append(b);
        }
      } else if (p.type === "en" && p.text) {
        bub.append(el("p", "part-en", p.text));
      }
    });
    const src = (d.sources || []).filter((s) => s && s.title);
    if (src.length) {
      const p = el("p", "srcs", t("chatSources") + ": ");
      src.forEach((s, k) => {
        if (k) p.append(", ");
        if (typeof s.url === "string" && s.url.startsWith("/") && !s.url.startsWith("//")) {
          const a = el("a", "", s.title); a.href = s.url; p.append(a);
        } else p.append(s.title);
      });
      bub.append(p);
    }
    bub.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }

  async function converse(text) {
    let d;
    try {
      const r = await post("/api/converse", { mode, q: text, history: hist.slice(-8) });
      if (!r.ok) return false;
      d = await r.json();
    } catch { return false; }
    if (!d || !["reply", "limited", "off_topic"].includes(d.status) || !Array.isArray(d.parts)) return false;
    turn("me", t("chatYou")).append(el("div", "pai", text));
    showReply(d);
    note.textContent = "";
    hist.push({ who: "me", text: text.slice(0, 600) });
    const ai = d.parts.map((p) => p.text).filter(Boolean).join(" ").slice(0, 600);
    if (ai) hist.push({ who: "ai", text: ai });
    hist = hist.slice(-8);
    saveHist();
    input.value = "";
    const left = d.status === "limited" ? 0 : Number(d.left);
    if (Number.isFinite(left)) {
      leftEl.hidden = false;
      leftEl.textContent = left > 0 ? t("chatLeft").replace("{n}", String(left)) : t("chatLimitOut");
      if (left <= 0) { input.disabled = true; submitBtn.disabled = true; }
    }
    return true;
  }

  let seq = 0;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    if (window.pdTrack) window.pdTrack(mode === "ask" ? "ask" : "chat");
    note.textContent = "…";
    const mine = ++seq;
    const handled = await converse(text);
    if (mine !== seq) return;
    if (handled) return;
    leftEl.hidden = true;
    if (mode === "ask") {
      try {
        const r = await fetch(askUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ q: text }), credentials: "same-origin" });
        if (!r.ok) throw new Error();
        const a = await r.json();
        if (mine !== seq) return;
        note.replaceChildren(answerCard(a));
      } catch {
        if (mine !== seq) return;
        note.textContent = t("offline") || "Could not reach the server.";
      }
      return;
    }
    try {
      const d = await (await fetch("/api/chat/match?q=" + encodeURIComponent(text))).json();
      if (mine !== seq) return;
      if (d.match) say(d.match); else miss(text);
    } catch {
      if (mine !== seq) return;
      note.textContent = t("offline") || "Could not reach the server.";
    }
  });
})();
