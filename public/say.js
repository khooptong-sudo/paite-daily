// How do I say this? Search /api/say, ask the community (/api/say/ask), your questions, popular wants, starter packs.
// Text only ever goes in through textContent.
document.addEventListener("DOMContentLoaded", () => {
  const $ = (id) => document.getElementById(id);
  const st = $("say-st"), say = (t) => { st.textContent = t; };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
  const PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>';
  const STOP = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.5" y="6.5" width="11" height="11" rx="1.5"/></svg>';
  const today = () => new Date().toISOString().slice(0, 10);
  const store = { get(k) { try { return JSON.parse(localStorage.getItem("pd:" + k)); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem("pd:" + k, JSON.stringify(v)); } catch (e) { /* storage blocked */ } } };
  const phone = () => { let id = store.get("phone"); if (!id) { id = crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2); store.set("phone", id); } return id; };

  // Hearing a clip
  let audio = null, on = null;
  const stop = () => { if (audio) audio.pause(); if (on) { on.innerHTML = PLAY; on.setAttribute("aria-label", on.dataset.label); } audio = on = null; };
  const hear = (b, src) => {
    const again = b === on; stop(); if (again) return;
    audio = new Audio(src); on = b; b.innerHTML = STOP; b.setAttribute("aria-label", "Stop");
    audio.addEventListener("ended", stop); audio.addEventListener("error", stop); audio.play().catch(stop);
  };
  const playBtn = (paite, src) => {
    const b = el("button", "dy-play play"); b.type = "button"; b.dataset.label = "Hear \u201c" + paite + "\u201d"; b.setAttribute("aria-label", b.dataset.label); b.innerHTML = PLAY;
    b.addEventListener("click", () => hear(b, src)); return b;
  };
  const shareBtn = (paite, english) => {
    const b = el("button", "dy-share", "Share picture"); b.type = "button";
    b.addEventListener("click", async () => { say("Making the picture..."); say(await window.pdShareCard.share("sentence", { paite, english }, today())); });
    return b;
  };
  const line = (paite, english) => { const d = el("div"); const p = el("p", "say-p", paite); p.lang = "pck"; d.append(p, el("p", "say-e", english)); return d; };

  // A phone session, as the dictionary does: Turnstile (interaction-only) then /api/session.
  let session = null, ready = null, widget = null, waiter = null;
  const loadTs = () => ready || (ready = new Promise((res, rej) => {
    if (window.turnstile) return res();
    window.onTurnstileLoad = res;
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=onTurnstileLoad"; s.async = true;
    s.onerror = () => { ready = null; rej(new Error("turnstile")); }; document.head.append(s);
  }));
  const token = () => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("turnstile timeout")), 20000);
    waiter = { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } };
    loadTs().then(() => {
      let box = $("turnstile"); if (!box) { box = el("div"); box.id = "turnstile"; document.body.append(box); }
      if (widget === null) widget = window.turnstile.render(box, { sitekey: document.documentElement.dataset.sitekey, appearance: "interaction-only", callback: (v) => waiter && waiter.resolve(v), "error-callback": () => waiter && waiter.reject(new Error("turnstile")) });
      else window.turnstile.reset(widget);
    }, (e) => waiter.reject(e));
  });
  const getSession = async () => {
    const r = await fetch("/api/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phoneId: phone(), turnstileToken: await token() }) });
    if (!r.ok) throw new Error("session");
    return (await r.json()).session;
  };
  const send = async (path, payload, retried) => {
    if (!session) session = await getSession();
    const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json", "X-Session": session }, body: JSON.stringify(payload) });
    if (r.status === 401 && !retried) { session = null; return send(path, payload, true); }
    return r;
  };

  const account = () => (window.pdAccountReady ? window.pdAccountReady.catch(() => null) : Promise.resolve(null));
  const canEmail = (a) => !!(a && a.email && a.verified);

  // Asking
  const ask = async (english, email, btn) => {
    btn.disabled = true; say("Sending...");
    try {
      const r = await send("/api/say/ask", { english, email });
      if (r.status === 429) { say("You have asked a lot today. Please try again tomorrow."); return false; }
      if (!r.ok) { say("Could not send. Please try again."); return false; }
      store.set("asked", true);
      say("Thank you. Paite speakers will translate it, and reviewers check it. Most answers come within a few days.");
      loadMine();
      return true;
    } catch (e) { say("Could not send. Please try again."); return false; } finally { btn.disabled = false; }
  };

  // Ask by voice: up to 20 seconds, a reviewer writes it down. Hidden without a microphone or MediaRecorder.
  if (window.MediaRecorder && navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
    const type = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"].find((t) => MediaRecorder.isTypeSupported(t)) || "";
    let rec = null, chunks = [], blob = null, started = 0, ms = 0, timer = null, tick = null;
    const line = (t) => { $("sv-line").textContent = t; };
    const state = (s) => {
      $("sv-box").hidden = s === "idle"; $("sv-rec").hidden = s !== "idle";
      $("sv-stop").hidden = s !== "recording"; ["sv-play", "sv-again", "sv-send"].forEach((i) => { $(i).hidden = s !== "done"; });
    };
    $("say-voice").hidden = false;
    $("sv-rec").addEventListener("click", async () => {
      let stream;
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (e) { say("The microphone is blocked. Allow it for this site, then try again."); return; }
      chunks = []; rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop()); clearTimeout(timer); clearInterval(tick);
        ms = Date.now() - started; blob = new Blob(chunks, { type: (rec.mimeType || type || "audio/webm").split(";")[0] });
        $("sv-audio").src = URL.createObjectURL(blob); $("sv-send").disabled = false;
        if (ms < 1000) { line("That was too short. Record again."); $("sv-send").disabled = true; } else line("Listen back, then send it.");
        state("done");
      };
      rec.start(); started = Date.now(); state("recording");
      const left = () => line("Recording. " + Math.max(0, 20 - Math.floor((Date.now() - started) / 1000)) + " s left.");
      left(); tick = setInterval(left, 500); timer = setTimeout(() => rec.state === "recording" && rec.stop(), 20000);
    });
    $("sv-stop").addEventListener("click", () => rec && rec.state === "recording" && rec.stop());
    $("sv-play").addEventListener("click", () => $("sv-audio").play());
    $("sv-again").addEventListener("click", () => { blob = null; line(""); state("idle"); });
    $("sv-send").addEventListener("click", async () => {
      if (!blob) return;
      $("sv-send").disabled = true; say("Sending...");
      try {
        const a = await account();
        const go = async () => fetch("/api/say/voice" + (canEmail(a) ? "?email=1" : ""), { method: "POST", body: blob, headers: { "content-type": blob.type, "X-Duration": String(ms), "X-Session": session } });
        if (!session) session = await getSession();
        let r = await go(); if (r.status === 401) { session = await getSession(); r = await go(); }
        if (r.status === 429) { say("You have asked a lot today. Please try again tomorrow."); $("sv-send").disabled = false; return; }
        if (!r.ok) throw new Error("send");
        store.set("asked", true); blob = null; line(""); state("idle");
        say("Thank you. A reviewer will listen and write your question down."); loadMine();
      } catch (e) { say("Could not send. Please try again."); $("sv-send").disabled = false; }
    });
  }

  // Search
  let current = "", priorCount = 0;
  const run = async (q) => {
    q = q.trim(); if (q.length < 2) { say("Type at least two letters."); return; }
    current = q; say("Looking...");
    let d;
    try { const r = await fetch("/api/say?q=" + encodeURIComponent(q)); if (!r.ok) throw new Error("say"); d = await r.json(); } catch (e) { say("Could not search. Please try again."); return; }
    history.replaceState(null, "", "/say?q=" + encodeURIComponent(q));
    const box = $("say-pairs"); box.replaceChildren();
    d.pairs.forEach((p) => {
      const c = el("section", "dy"); c.append(line(p.paite, p.english));
      const b = el("div", "dy-b"); if (p.audio) b.append(playBtn(p.paite, p.audio)); b.append(shareBtn(p.paite, p.english)); c.append(b); box.append(c);
    });
    const ws = $("say-words"); ws.replaceChildren();
    d.words.forEach((w) => { const li = el("li"), a = el("a"); a.href = w.href; const p = el("span", "say-p", w.paite); p.lang = "pck"; a.append(p, el("p", "say-e", w.english)); li.append(a); ws.append(li); });
    $("say-wh").hidden = !d.words.length;
    priorCount = d.asked ? d.asked.count : 0;
    $("say-askq").textContent = "\u201c" + d.q + "\u201d";
    $("say-asked").textContent = priorCount ? (priorCount === 1 ? "1 other person asked this too." : priorCount + " others asked this too.") : "";
    const a = await account(); $("say-mail").hidden = !canEmail(a);
    $("say-res").hidden = false;
    say(d.pairs.length || d.words.length ? "" : "Nothing checked yet for this. You can ask the community.");
  };
  $("say-form").addEventListener("submit", (e) => { e.preventDefault(); run($("say-q").value); });
  $("say-askform").addEventListener("submit", async (e) => {
    e.preventDefault();
    const a = await account();
    if (await ask(current, canEmail(a) && $("say-email").checked, e.submitter || e.target.querySelector("button"))) { priorCount++; $("say-asked").textContent = ""; }
  });

  // Your questions
  const loadMine = async () => {
    const a = await account();
    if (!a && !store.get("asked")) return;
    const h = {};
    try { if (store.get("asked")) { if (!session) session = await getSession(); h["X-Session"] = session; } } catch (e) { if (!a) return; }
    let d;
    try { const r = await fetch("/api/say/mine", { headers: h }); if (!r.ok) return; d = await r.json(); } catch (e) { return; }
    const ul = $("say-mine"); ul.replaceChildren();
    d.requests.forEach((x) => {
      const li = el("li");
      if (x.status === "answered") {
        const l = line(x.paite, x.english);
        if (x.new) l.firstChild.append(el("span", "say-new", "New"));
        const b = el("div", "say-btns"); if (x.audio) b.append(playBtn(x.paite, x.audio)); b.append(shareBtn(x.paite, x.english));
        li.append(l, b);
      } else { li.append(el("p", "say-p", x.english), el("p", "say-e", "Waiting for a translation")); }
      ul.append(li);
    });
    (d.voice || []).forEach((v) => {
      const li = el("li");
      li.append(el("p", "say-p", v.status === "pending" ? "Your voice question" : "Voice question"), el("p", "say-e", v.status === "pending" ? "Waiting to be written down" : "We could not use your voice question. Please try again or type it."));
      ul.prepend(li);
    });
    const n = d.requests.length + (d.voice || []).length;
    $("mine").hidden = !n;
    if (location.hash === "#mine" && n) $("mine").scrollIntoView();
  };

  // Things people want to say
  fetch("/api/say/wants").then((r) => r.json()).then((d) => {
    const fill = (ul, rows, answered) => rows.forEach((x) => {
      const li = el("li");
      if (answered) { li.append(line(x.paite, x.english)); } else {
        li.append(el("p", "say-p", x.english));
        const a = el("a", "say-help", "Help translate"); a.href = "/"; li.append(a);
      }
      ul.append(li);
    });
    fill($("wants-a"), d.answered, true); fill($("wants-w"), d.waiting, false);
    $("wants-ah").hidden = !d.answered.length; $("wants-wh").hidden = !d.waiting.length;
    $("wants").hidden = !(d.answered.length || d.waiting.length);
  }).catch(() => {});

  // Starter packs
  fetch("/api/say/packs").then((r) => r.json()).then((d) => {
    const tabs = $("say-tabs"), ul = $("say-pack");
    const show = (p) => {
      [...tabs.children].forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.id === p.id)));
      ul.replaceChildren();
      p.phrases.forEach((x) => {
        const li = el("li");
        if (x.paite) {
          li.append(line(x.paite, x.english));
          const b = el("div", "say-btns"); if (x.audio) b.append(playBtn(x.paite, x.audio)); b.append(shareBtn(x.paite, x.english)); li.append(b);
        } else {
          li.append(el("p", "say-p", x.english), el("p", "say-e", "Not translated yet"));
          const b = el("div", "say-btns"), k = el("button", "", "Ask"); k.type = "button";
          k.addEventListener("click", async () => { const a = await account(); if (await ask(x.english, canEmail(a), k)) { k.textContent = "Asked"; k.disabled = true; } });
          b.append(k); li.append(b);
        }
        ul.append(li);
      });
    };
    d.packs.forEach((p) => { const b = el("button", "", p.title); b.type = "button"; b.dataset.id = p.id; b.addEventListener("click", () => { show(p); location.hash = "packs"; }); tabs.append(b); });
    const want = location.hash.slice(1);
    show(d.packs.find((p) => p.id === want) || d.packs[0]);
  }).catch(() => {});

  loadMine();
  const q0 = new URLSearchParams(location.search).get("q");
  if (q0) { $("say-q").value = q0; run(q0); }
});
