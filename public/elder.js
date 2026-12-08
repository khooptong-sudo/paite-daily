// Ask an Elder (/elder and /elder/answer). Text only ever goes in through textContent. Needs the account script (deferred).
document.addEventListener("DOMContentLoaded", () => {
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const root = document.querySelector(".elder");
  const account = () => (window.pdAccountReady ? window.pdAccountReady.catch(() => null) : Promise.resolve(null));
  const post = (url, body, headers) => fetch(url, { method: "POST", headers: headers || { "content-type": "application/json" }, body, credentials: "same-origin" });
  const signIn = (box, msg) => { if (window.pdSignInCard) window.pdSignInCard(box, msg); else box.textContent = msg; };
  const mmss = (ms) => Math.floor(ms / 60000) + ":" + String(Math.floor(ms / 1000) % 60).padStart(2, "0");

  const answerBlock = (a) => {
    const d = el("div", "el-ans");
    const au = el("audio"); au.controls = true; au.preload = "none"; au.src = a.audio; au.setAttribute("aria-label", "Voice answer, " + mmss(a.durationMs));
    d.append(au);
    if (a.transcript) { const t = el("p", "el-t", a.transcript); t.lang = "pck"; d.append(t); }
    d.append(el("p", "el-by", "Answered by " + (a.name || "a Paite speaker")));
    return d;
  };

  if (root.dataset.page === "ask") {
    const st = $("ask-st");
    $("ask-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const q = $("ask-q"), btn = e.target.querySelector("button");
      btn.disabled = true; st.textContent = "Sending...";
      try {
        const r = await post("/api/elder/ask", JSON.stringify({ text: q.value }));
        const j = await r.json().catch(() => ({}));
        if (r.status === 401) { signIn($("ask-card"), "Sign in to ask a question."); st.textContent = ""; }
        else if (r.ok) { q.value = ""; st.textContent = "Thank you. A reviewer will read your question first. You will find it under Your questions."; loadMine(); }
        else st.textContent = j.message || "Please write a question of at least 5 letters.";
      } catch { st.textContent = "No connection. Please try again."; }
      btn.disabled = false;
    });

    const group = (box, title, items, draw) => {
      if (!items.length) return;
      box.append(el("h3", "el-h", title));
      for (const it of items) { const d = el("div", "el-item"); draw(d, it); box.append(d); }
    };
    const loadMine = async () => {
      const a = await account();
      if (!a) return;
      let j; try { const r = await fetch("/api/elder/mine", { credentials: "same-origin" }); if (!r.ok) return; j = await r.json(); } catch { return; }
      const box = $("mine-list"); box.textContent = "";
      const q = (d, it) => d.append(el("p", "el-q", it.text));
      const done = j.items.filter((i) => i.answers.length), rest = j.items.filter((i) => !i.answers.length);
      group(box, "Waiting for review", rest.filter((i) => i.status === "pending"), q);
      group(box, "Waiting for an elder", rest.filter((i) => i.status === "open"), q);
      group(box, "Answered", done, (d, it) => { q(d, it); for (const x of it.answers) d.append(answerBlock(x)); });
      group(box, "Not taken", rest.filter((i) => i.status === "rejected" || i.status === "closed"), (d, it) => { q(d, it); if (it.note) d.append(el("p", "el-by", it.note)); });
      $("mine").hidden = !j.items.length;
    };
    account().then((a) => { if (a === null) signIn($("ask-card"), "Sign in to ask a question."); });
    loadMine();

    let last = 0;
    const loadAnswered = async () => {
      let j; try { const r = await fetch("/api/elder/answered" + (last ? "?before=" + last : "")); if (!r.ok) return; j = await r.json(); } catch { return; }
      const box = $("answered-list");
      for (const it of j.items) {
        const d = el("div", "el-item"), p = el("p", "el-q"), a = el("a", "", it.text); a.href = "/elder/" + it.id; p.append(a); d.append(p);
        for (const x of it.answers) d.append(answerBlock(x));
        box.append(d); last = it.id;
      }
      $("answered-empty").hidden = !!box.children.length;
      $("answered-more").hidden = !j.more;
    };
    $("answered-more").addEventListener("click", loadAnswered);
    loadAnswered();
  }

  if (root.dataset.page === "answer") {
    const MIMES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
    const st = $("ans-st");
    let active = null;
    const stopActive = () => { if (active) { active(); active = null; } };

    const card = (q, list) => {
      const c = el("section", "el-item"), p = el("p", "el-q", q.text);
      c.append(p);
      if (q.sent) { c.append(el("p", "el-by", "You sent an answer. A reviewer will listen to it.")); list.append(c); return; }
      const open = el("button", "", "Record an answer"); open.type = "button";
      c.append(open); list.append(c);
      open.addEventListener("click", () => { open.hidden = true; form(q, c); });
    };

    const form = (q, c) => {
      const f = el("form", "el-form");
      const rec = el("button", "", "Start recording"); rec.type = "button";
      const timer = el("p", "el-by", "0:00"); timer.setAttribute("role", "timer");
      const play = el("audio"); play.controls = true; play.hidden = true; play.setAttribute("aria-label", "Your recording");
      const again = el("button", "", "Record again"); again.type = "button"; again.hidden = true;
      const ch = el("fieldset"); ch.append(el("legend", "el-h", "How may your answer be shared?"));
      for (const [v, t] of [["open", root.dataset.open], ["wiki", root.dataset.wiki]]) {
        const l = el("label", "el-opt"), r = el("input"); r.type = "radio"; r.name = "consent-" + q.id; r.value = v; r.checked = v === "open";
        l.append(r, el("span", "", t)); ch.append(l);
      }
      const nm = el("label", "el-opt"), nmc = el("input"); nmc.type = "checkbox"; nmc.checked = true; nm.append(nmc, el("span", "", "Show my name"));
      const dl = el("label", "el-l", "Type what you said (optional)"), dt = el("textarea"); dt.maxLength = 1000; dt.lang = "pck"; dl.append(dt);
      const send = el("button", "", "Send"); send.type = "submit"; send.disabled = true;
      const msg = el("p", "el-note"); msg.setAttribute("role", "status"); msg.setAttribute("aria-live", "polite");
      f.append(rec, timer, play, again, ch, nm, dl, send, msg);
      c.append(f);

      let blob = null, ms = 0, mr = null, stream = null, t0 = 0, tick = null, url = null;
      const finish = () => { if (mr && mr.state !== "inactive") mr.stop(); };
      const clear = () => { blob = null; if (url) URL.revokeObjectURL(url); url = null; play.hidden = true; again.hidden = true; send.disabled = true; timer.textContent = "0:00"; };
      const start = async () => {
        stopActive();
        if (!window.MediaRecorder || !navigator.mediaDevices) { msg.textContent = "This browser cannot record. Please use Chrome or Safari."; return; }
        const mime = MIMES.find((m) => MediaRecorder.isTypeSupported(m)) || "";
        try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { msg.textContent = "The microphone is not allowed. Allow it in the browser settings and try again."; return; }
        msg.textContent = ""; clear();
        const chunks = []; mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
        mr.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
        mr.onstop = () => {
          clearInterval(tick); stream.getTracks().forEach((x) => x.stop()); active = null;
          ms = Math.round(performance.now() - t0);
          blob = new Blob(chunks, { type: (mr.mimeType || mime || "audio/webm").split(";")[0] });
          url = URL.createObjectURL(blob); play.src = url; play.hidden = false; again.hidden = false; rec.textContent = "Start recording"; send.disabled = false;
        };
        t0 = performance.now(); mr.start(1000); active = finish; rec.textContent = "Stop recording";
        tick = setInterval(() => { const m = performance.now() - t0; timer.textContent = mmss(m); if (m >= 119000) finish(); }, 250);
      };
      rec.addEventListener("click", () => { if (mr && mr.state === "recording") finish(); else start(); });
      again.addEventListener("click", () => { clear(); start(); });
      f.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (!blob) return;
        if (ms < 2000) { msg.textContent = "That was very short. Please record at least two seconds."; return; }
        send.disabled = true; msg.textContent = "Sending...";
        const draft = dt.value.trim();
        const h = { "content-type": blob.type, "X-Duration": String(Math.min(ms, 120000)), "X-Consent": f.querySelector("input[type=radio]:checked").value, "X-Show-Name": nmc.checked ? "1" : "0" };
        if (draft) h["X-Draft"] = btoa(String.fromCharCode(...new TextEncoder().encode(draft)));
        try {
          const r = await post("/api/elder/answer?q=" + q.id, blob, h);
          const j = await r.json().catch(() => ({}));
          if (r.ok) { f.remove(); c.append(el("p", "el-by", "Thank you. A reviewer will listen to your answer before anyone else can.")); return; }
          msg.textContent = r.status === 401 ? "Please sign in again." : j.message || "Could not send. Please try again.";
        } catch { msg.textContent = "No connection. Please try again."; }
        send.disabled = false;
      });
    };

    account().then(async (a) => {
      if (!a) { signIn($("ans-card"), "Sign in to answer a question."); return; }
      let j; try { const r = await fetch("/api/elder/open", { credentials: "same-origin" }); if (!r.ok) { st.textContent = "Could not load the questions."; return; } j = await r.json(); } catch { st.textContent = "No connection."; return; }
      for (const q of j.items) card(q, $("ans-list"));
      $("ans-empty").hidden = !!j.items.length;
    });
  }
});
