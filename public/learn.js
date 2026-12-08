// Daily lesson. Progress stays in localStorage. Signed in, finished days are also kept on the account so the streak follows the person.
// normalise, oneOff, graceStreak and levelFor mirror src/learn.ts.
(() => {
  const root = document.getElementById("learn");
  if (!root || !root.getClientRects().length) return; // hidden (the home card on desktop)
  const KEY = "pd-learn";
  const load = () => { try { return Object.assign({ lessons: 0, days: [], pick: 0 }, JSON.parse(localStorage.getItem(KEY) || "{}")); } catch (e) { return { lessons: 0, days: [], pick: 0 }; } };
  const save = (s) => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { /* private mode */ } };
  const normalise = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "").replace(/\s+/g, " ").trim();
  const oneOff = (a, b) => {
    a = normalise(a); b = normalise(b);
    if (a === b) return true;
    if (Math.abs(a.length - b.length) > 1) return false;
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
    const s = a.length < b.length ? a : b, l = a.length < b.length ? b : a;
    return s.slice(i) === l.slice(i + 1);
  };
  const dayNo = (d) => Math.floor(Date.parse(d + "T00:00:00Z") / 86400000);
  const graceStreak = (days, today) => {
    const done = new Set(days.map(dayNo));
    if (!done.size) return 0;
    const first = Math.min(...done);
    let d = dayNo(today), streak = 0, lastMiss = Infinity;
    if (!done.has(d)) d--;
    for (; d >= first; d--) {
      if (done.has(d)) { streak++; continue; }
      if (lastMiss - d < 7) break;
      lastMiss = d;
    }
    return streak;
  };
  const levelFor = (n) => (n >= 15 ? 3 : n >= 5 ? 2 : 1);
  const NAMES = ["", "Listener", "Reader", "Writer"];
  const shuffle = (xs) => { const a = xs.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const playBtn = (audio) => { const b = el("button", "play"); b.type = "button"; b.dataset.audio = audio.replace("/audio/", ""); if (window.pdPlayInit) setTimeout(window.pdPlayInit, 0); return b; };
  const btn = (text, cls, fn) => { const b = el("button", "ln-b" + (cls ? " " + cls : ""), text); b.type = "button"; b.addEventListener("click", fn); return b; };

  const st = load();
  let auto = levelFor(st.lessons), level = auto, badges = null, grp = null;
  const JSON_POST = { "content-type": "application/json" };
  const post = (path, body) => fetch(path, { method: "POST", credentials: "same-origin", headers: JSON_POST, body: JSON.stringify(body) });
  // Signed in: bring the account's days to this phone (the first time, send this phone's days up), and send any day of this phone's the account lacks (a day finished offline or signed out).
  const sync = async () => {
    // account.js is deferred and this script is not: wait until deferred scripts have run.
    if (document.readyState === "loading") await new Promise((r) => document.addEventListener("DOMContentLoaded", r, { once: true }));
    if (!window.pdAccountReady) return;
    const a = await window.pdAccountReady;
    if (!a) return;
    try {
      const flag = "pd-learn-synced:" + a.id;
      const first = !localStorage.getItem(flag);
      const r = first ? await post("/api/learn/sync", { days: st.days, pick: st.pick }) : await fetch("/api/learn/me", { credentials: "same-origin" });
      if (!r.ok) return;
      if (first) localStorage.setItem(flag, "1");
      let d = await r.json();
      const miss = st.days.filter((x) => !d.days.includes(x));
      if (!first && miss.length) { const x = await post("/api/learn/sync", { days: miss, pick: d.pick }); if (x.ok) d = await x.json(); }
      st.days = d.days; st.lessons = d.lessons; st.pick = d.pick; badges = d.badges;
      save(st);
      const gr = await fetch("/api/groups", { credentials: "same-origin" });
      if (gr.ok) grp = (await gr.json()).groups.find((x) => !x.closed) || null;
    } catch (e) { /* offline: this phone's copy is used and the account is tried again next time */ }
  };
  const settle = () => { auto = levelFor(st.lessons); level = st.pick >= 1 && st.pick <= auto ? st.pick : auto; };
  let started = false;
  let data, idx = 0, steps = [], si = 0, tried = 0, right = 0;

  const screen = (title, ...nodes) => {
    root.textContent = "";
    const h = el("h2", "", title); h.tabIndex = -1;
    root.append(h, ...nodes);
    if (started) h.focus({ preventScroll: false }); // only after Start, so the home page does not jump
    return h;
  };
  const feedback = () => { const f = el("p", "ln-fb"); f.setAttribute("role", "status"); return f; };
  const bar = () => el("div", "ln-bar", `Sentence ${idx + 1} of ${data.items.length}`);
  const next = () => { si++; if (si >= steps.length) { idx++; start(); } else step(); };
  const cont = (label) => btn(label || "Next", "ln-go", next);

  const groupLine = () => { const p = el("p", "ln-quiet"); const a = el("a", "", grp ? `${grp.name}: ${grp.lessons} of ${grp.goal} lessons this month` : "Learning with friends? Make or join a group."); a.href = grp ? "/learn/group/" + grp.id : "/learn/group"; p.append(a); const w = el("a", "", "See groups helping Paite"); w.href = "/groups"; p.append(" · ", w); return p; };
  const levelPicker = () => {
    const w = el("label", "ln-sel", "Level ");
    const sel = el("select");
    for (let i = 1; i <= auto; i++) { const o = el("option", "", `${i} ${NAMES[i]}`); o.value = i; if (i === level) o.selected = true; sel.append(o); }
    sel.addEventListener("change", () => { st.pick = Number(sel.value); save(st); const done = () => location.reload(); window.pdAccount ? post("/api/learn/sync", { days: st.days, pick: st.pick }).then(done, done) : done(); });
    w.append(sel);
    return auto > 1 ? w : el("span");
  };

  const hear = (it) => {
    const p = el("p", "ln-p"); p.lang = "pck"; p.textContent = it.paite; p.hidden = true;
    const go = cont("Next"); go.hidden = true;
    const pb = playBtn(it.audio);
    pb.setAttribute("aria-label", "Listen");
    pb.addEventListener("click", () => { p.hidden = false; go.hidden = false; });
    screen("Listen", bar(), el("p", "", "Tap to hear it. The words show after you listen."), pb, p, go);
  };

  const mean = (it) => {
    const fb = feedback();
    const p = el("p", "ln-p"); p.lang = "pck"; p.textContent = it.paite;
    const list = el("div");
    const done = (ok) => { tried++; if (ok) right++; };
    it.choices.forEach((c, i) => {
      const b = btn(c, "", () => {
        if (list.dataset.done) return;
        list.dataset.done = "1";
        const ok = i === it.answerIndex;
        done(ok);
        b.classList.add(ok ? "ln-ok" : "ln-no");
        if (!ok) list.children[it.answerIndex].classList.add("ln-ok");
        fb.textContent = ok ? "Yes, that is right." : "Not quite. This one is right.";
        const n = cont(); list.append(n); n.focus();
      });
      list.append(b);
    });
    screen("What does it mean?", bar(), p, it.audio ? playBtn(it.audio) : el("span"), list, fb);
  };

  const build = (it) => {
    const words = it.paite.trim().split(/\s+/);
    const fb = feedback();
    const tray = el("div", "ln-tiles"); tray.setAttribute("aria-label", "Your sentence");
    const pool = el("div", "ln-tiles"); pool.setAttribute("aria-label", "Words to choose from");
    const order = words.length > 1 && normalise(words.join(" ")) ? shuffle(words) : words;
    const tile = (w) => { const b = el("button", "", w); b.type = "button"; b.lang = "pck"; b.addEventListener("click", () => { (b.parentNode === pool ? tray : pool).append(b); }); return b; };
    order.forEach((w) => pool.append(tile(w)));
    const check = btn("Check", "ln-go", () => {
      const got = [...tray.children].map((b) => b.textContent).join(" ");
      const ok = normalise(got) === normalise(it.paite);
      tried++; if (ok) right++;
      fb.textContent = ok ? "Yes, that is right." : "Not quite. It is: " + it.paite;
      check.remove();
      const n = cont(); root.append(n); n.focus();
    });
    screen("Build it in Paite", bar(), el("p", "ln-p", it.english), tray, pool, check, fb);
  };

  const write = (it) => {
    const fb = feedback();
    const inp = el("input"); inp.type = "text"; inp.autocomplete = "off"; inp.autocapitalize = "none"; inp.spellcheck = false; inp.setAttribute("aria-label", "Type what you hear");
    const check = btn("Check", "ln-go", () => {
      const ok = oneOff(inp.value, it.paite);
      const exact = normalise(inp.value) === normalise(it.paite);
      tried++; if (ok) right++;
      fb.textContent = exact ? "Yes, that is right." : ok ? "Almost. One letter is different: " + it.paite : "Not quite. It is: " + it.paite;
      check.remove();
      const n = cont(); root.append(n); n.focus();
    });
    screen("Write what you hear", bar(), playBtn(it.audio), inp, check, fb);
  };

  const say = (it) => {
    const fb = feedback();
    const p = el("p", "ln-p"); p.lang = "pck"; p.textContent = it.paite;
    const back = el("div");
    let rec = null, chunks = [], stream = null, url = null;
    const rb = btn("Record yourself", "", async () => {
      if (rec) { rec.stop(); return; }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        rec = new MediaRecorder(stream); chunks = [];
        rec.ondataavailable = (e) => chunks.push(e.data);
        rec.onstop = () => {
          stream.getTracks().forEach((t) => t.stop());
          if (url) URL.revokeObjectURL(url);
          url = URL.createObjectURL(new Blob(chunks, { type: rec.mimeType }));
          rec = null; rb.textContent = "Record again";
          back.textContent = "";
          const a = el("audio"); a.controls = true; a.src = url; back.append(a);
          fb.textContent = "This stays on your phone. Listen, then compare it with the speaker.";
        };
        rec.start(); rb.textContent = "Stop";
      } catch (e) { fb.textContent = "We could not use the microphone. You can skip this step."; }
    });
    const link = el("a", "ln-b", "Record it for Paite Daily"); link.href = "/record/";
    screen("Say it", bar(), p, it.audio ? playBtn(it.audio) : el("span"), rb, back, fb, link, cont("Next"));
  };

  const STEP = { hear, mean, build, write, say };
  const step = () => STEP[steps[si]](data.items[idx]);
  const start = () => {
    started = true;
    if (idx >= data.items.length) return finish();
    const it = data.items[idx];
    steps = [];
    if (it.audio) steps.push("hear");
    steps.push("mean");
    if (level >= 2) steps.push("build");
    if (level >= 3 && it.audio) steps.push("write");
    if (level >= 3) steps.push("say");
    si = 0; step();
  };

  const finish = () => {
    const today = data.date;
    if (!st.days.includes(today)) {
      st.days.push(today); st.lessons++;
      const entry = { day: today, level, score: tried ? Math.round((right / tried) * 100) : null };
      if (window.pdAccount) post("/api/learn/done", entry).catch(() => { /* the next visit sends it */ });
    }
    st.days = st.days.slice(-400);
    save(st);
    const streak = graceStreak(st.days, today);
    const next = st.lessons < 5 ? `${5 - st.lessons} more lessons to Reader` : st.lessons < 15 ? `${15 - st.lessons} more lessons to Writer` : "You are a Writer";
    const list = el("ul", "ln-l");
    data.items.forEach((it) => {
      const li = el("li"); const b = el("b", "", it.paite); b.lang = "pck";
      li.append(b, el("div", "", it.english));
      if (it.audio) li.append(playBtn(it.audio));
      list.append(li);
    });
    const share = btn("Share today's lesson", "", async () => {
      const url = location.origin + "/learn";
      try { if (navigator.share) { await navigator.share({ title: "Paite Daily lesson", url }); return; } } catch (e) { return; }
      try { await navigator.clipboard.writeText(url); share.textContent = "Link copied"; } catch (e) { share.textContent = url; }
    });
    const pic = el("a", "ln-b", "Share a picture"); pic.href = "/daily#sentence";
    const sayQ = el("p", "ln-quiet"); const sayA = el("a", "", "How do I say…?"); sayA.href = "/say"; sayQ.append(sayA);
    const score = tried ? el("p", "", `You got ${right} of ${tried} right.`) : el("p", "", "You have done today's lesson. A new one comes tomorrow.");
    const earned = badges ? [badges.contributor && "Contributor", badges.reviewer && "Reviewer"].filter(Boolean) : [];
    const extra = [];
    if (earned.length) extra.push(el("p", "", "Badges: " + earned.join(", ")));
    if (window.pdAccount === null) { const q = el("p", "ln-quiet", "Sign in to keep your streak on every phone. "); const a = el("a", "", "Sign in"); a.href = "/signin?next=/learn"; q.append(a); extra.push(q); }
    screen("Lesson done", el("p", "", `Streak: ${streak} ${streak === 1 ? "day" : "days"}. Level ${level}, ${NAMES[level]}. ${next}.`), score, ...extra, groupLine(), list, share, pic, sayQ, levelPicker());
  };

  const empty = () => screen("Lessons start soon", el("p", "", "There are not enough checked sentences yet. Please come back soon."));
  sync().then(() => { settle(); return fetch("/api/learn/today?level=" + level); }).then((r) => r.json()).then((d) => {
    data = d;
    if (!d.items || !d.items.length) return empty();
    const last = st.days.length ? st.days[st.days.length - 1] : null;
    if (st.days.includes(d.date)) return finish();
    const hi = el("p", "", last && graceStreak(st.days, d.date) === 0 ? "Welcome back. Today's lesson is ready." : "Five sentences, about three minutes.");
    screen("Today's lesson", hi, levelPicker(), btn("Start", "ln-go", start), groupLine());
  }).catch(() => screen("Lesson", el("p", "", "We could not load today's lesson. Please check your connection and try again.")));
})();
