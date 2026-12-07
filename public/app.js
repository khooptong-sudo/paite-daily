(() => {
  const S = window.STRINGS;
  const $ = (id) => document.getElementById(id);
  const store = {
    get(k, d) { try { const v = localStorage.getItem("pd:" + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem("pd:" + k, JSON.stringify(v)); } catch {} },
  };
  // A missing key must never stop the page: fall back to empty text.
  const t = (key) => (!S[key] ? "" : S[key].pai ? `${S[key].pai}` : S[key].en);
  const tBoth = (key) => (!S[key] ? "" : S[key].pai ? `${S[key].pai}<small>${S[key].en}</small>` : S[key].en);

  document.querySelectorAll("[data-s]").forEach((el) => { el.innerHTML = tBoth(el.dataset.s); });
  $("explanation").placeholder = t("explanationHint");
  // First visit only: one quiet line saying what the site is. Closing it, or sending a first answer, puts it away for good.
  const welcomed = () => { $("welcome").hidden = true; store.set("welcomed", 1); };
  if (!store.get("welcomed", 0)) $("welcome").hidden = false;
  $("welcome-x").addEventListener("click", welcomed);
  document.querySelectorAll("[data-hint]").forEach((el) => { const h = S[el.dataset.hint]; el.placeholder = h.pai ? `${h.pai} · ${h.en}` : h.en; });
  // Where you learned it: optional, kept on this phone so it is typed once.
  $("place").value = store.get("place", "");
  $("place").addEventListener("change", () => store.set("place", $("place").value.trim()));

  let phoneId = store.get("phone", null);
  // Older Android browsers have no crypto.randomUUID; the id only has to be unique enough.
  const newId = () => (crypto.randomUUID ? crypto.randomUUID() : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  }));
  if (!phoneId) { phoneId = newId(); store.set("phone", phoneId); }
  let session = null, current = null;

  const status = (msg, ok = false) => { $("status").innerHTML = msg; $("status").className = "status " + (ok ? "ok" : msg ? "err" : ""); };
  const todayKey = () => "count:" + new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  // Today's count is still kept on the phone (week and milestone logic read it); the header no longer shows it.
  const showToday = () => {};

  // Defined before the deferred Turnstile script runs (this file is a plain script at the end of <body>).
  // Both scripts are deferred and Turnstile comes first, so it may already be here.
  const turnstileReady = new Promise((res) => { if (window.turnstile) res(); else window.onTurnstileLoad = res; });
  let widgetId = null, waiter = null;

  function turnstileToken() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { if (waiter === me) waiter = null; reject(new Error("turnstile timeout")); }, 15000);
      const me = waiter = {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      };
      turnstileReady.then(() => {
        if (widgetId === null) {
          widgetId = window.turnstile.render("#turnstile", {
            sitekey: document.documentElement.dataset.sitekey,
            appearance: "interaction-only",
            callback: (v) => waiter && waiter.resolve(v),
            "error-callback": () => waiter && waiter.reject(new Error("turnstile")),
          });
        } else {
          window.turnstile.reset(widgetId);
        }
      }).catch((e) => waiter && waiter.reject(e));
    });
  }

  let sessionP = null;
  async function getSession() {
    const r = await fetch("/api/session", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ phoneId, turnstileToken: await turnstileToken() }) });
    if (!r.ok) throw new Error("session");
    return (await r.json()).session;
  }

  async function api(path, opts = {}, retried = false) {
    if (!session) {
      if (!sessionP) sessionP = getSession().finally(() => { sessionP = null; });
      session = await sessionP;
    }
    const r = await fetch(path, { ...opts, headers: { "content-type": "application/json", ...opts.headers, "X-Session": session } });
    if (r.status === 401) {
      // "sign_in": the phone's session is fine but there is no account. The send forms give way to the sign-in card.
      const j = await r.clone().json().catch(() => ({}));
      if (j.error === "sign_in") { window.pdAccount = null; gateForms(); showOutbox(); return r; }
      if (!retried) { session = null; return api(path, opts, true); }
    }
    return r;
  }

  // Sending needs an account (plan 043). Signed out, each send form gives way to a sign-in card; reading stays open.
  function gateForms() {
    const G = window.pdGate;
    if (!G) return;
    G($("form"), ".actions, #outbox-note, .ask, .status");
    G($("meaning-form")); G($("link-form")); G($("word-form"));
    document.querySelectorAll("form.saying").forEach((f) => G(f));
  }
  if (window.pdAccountReady) window.pdAccountReady.then((a) => { if (a === null) { gateForms(); showOutbox(); } else if (a) flushOutbox(); });
  // hear.js records through the same session, and asks for the name through the same card.
  window.paiteApi = api;
  window.paiteAskName = askName;

  // Empty pool with a refill running: poll every 5 s for up to 60 s, then show the empty text and Retry.
  let pollTimer = null, pollUntil = 0;
  const giveUp = () => { clearTimeout(pollTimer); current = null; $("sentence").innerHTML = tBoth("empty"); $("retry").hidden = false; };
  document.addEventListener("visibilitychange", () => { if (document.hidden && pollTimer) giveUp(); });
  $("retry").addEventListener("click", () => next());

  // Ask a relative: /?s=<id> opens that sentence; the address is tidied so a reload is a normal visit.
  let sharedId = Number(new URLSearchParams(location.search).get("s")) || null;
  if (sharedId) { const u = new URL(location.href); u.searchParams.delete("s"); history.replaceState(null, "", u); }

  // The answer box takes focus without the browser scrolling to it, which used to stop halfway and
  // cut the greeting in two. On arrival the page stays at the top, greeting whole. After a send or a
  // skip, if the box is out of view, the section is brought up to the top edge, greeting fully gone.
  let firstCard = true;
  function focusAnswer() {
    const box = $("paite");
    box.focus({ preventScroll: true });
    if (firstCard) { firstCard = false; return; }
    const r = box.getBoundingClientRect();
    if (r.top >= 0 && r.bottom <= innerHeight) return;
    const sec = box.closest(".card") || box;
    sec.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }

  async function next(polling = false) {
    clearTimeout(pollTimer); pollTimer = null; $("retry").hidden = true;
    if (!polling) $("sentence").innerHTML = tBoth("loading");
    $("send").disabled = true;
    $("skip").disabled = true;
    try {
      // A link from Ask a relative (/?s=<id>) asks for that sentence once.
      const r = await api(sharedId ? `/api/next?s=${sharedId}` : "/api/next");
      sharedId = null;
      if (r.status === 202) {
        current = null;
        if (!polling) pollUntil = Date.now() + 60000;
        $("sentence").innerHTML = tBoth("refilling");
        pollTimer = setTimeout(() => { pollTimer = null; if (document.hidden || Date.now() >= pollUntil) giveUp(); else next(true); }, 5000);
        return;
      }
      if (r.status === 204) { giveUp(); return; }
      current = await r.json();
      const rev = current.direction === "pai2en";
      $("label").innerHTML = tBoth(rev ? "reverseTitle" : "translate");
      $("paite").setAttribute("aria-label", rev ? "English" : "Paite");
      { const h = S[rev ? "hintAnswerRev" : "hintAnswer"]; $("paite").placeholder = h.pai ? `${h.pai} · ${h.en}` : h.en; }
      if (window.pdLang) window.pdLang($("paite"), rev ? "en" : "pai");
      document.querySelector(".register").hidden = rev;
      $("sentence").textContent = current.english;
      $("sentence").dataset.id = current.id;
      $("shared-note").hidden = !(current.shared || current.sharedGone);
      $("shared-note").innerHTML = current.shared ? tBoth("sharedHello") : current.sharedGone ? tBoth("sharedGone") : "";
      $("send").disabled = false;
      // While the name ask is open, do not pull focus (and the scroll) back to the answer box.
      if ($("ask-name").hidden) focusAnswer();
      if (window.pdTrack) window.pdTrack("card");
    } catch (e) {
      current = null;
      $("sentence").textContent = "";
      $("send").disabled = false;
      // The challenge and the session are not the visitor's connection. Say so, so a reload is the obvious next step.
      const blocked = e && (/^turnstile/.test(e.message) || e.message === "session");
      // Offline keeps whatever status is showing, so "Saved on this phone" is not wiped.
      if (blocked || navigator.onLine !== false) status(tBoth(blocked ? "verifyFailed" : "offline"));
      if (!blocked) $("sentence").textContent = "You are offline. Answers you already sent are saved and will go when you are back.";
    } finally {
      $("skip").disabled = false;
    }
  }

  // After every entry, a thank-you line with the account's name. No name is asked for: it is the account's.
  // ask-name:start
  function askName(from) {
    const who = window.pdAccount && window.pdAccount.name;
    if (!who) return;
    const box = $("ask-name");
    const host = from && from.closest("section.card");
    if (host && host !== box.parentElement) host.append(box);
    $("thanks-line").textContent = (S.thankYou.pai ? `${S.thankYou.pai}, ${who}. ` : "") + `${S.thankYou.en}, ${who}.`;
    box.hidden = false;
    box.scrollIntoView({ block: "nearest" });
  }
  // ask-name:end

  // Answers typed with no network wait in localStorage and go one by one, oldest first.
  const showOutbox = () => {
    const n = store.get("outbox", []).length;
    $("outbox-note").hidden = !n;
    // Signed out, the saved answers wait for an account: the note says so.
    $("outbox-note").textContent = !n ? "" : window.pdAccount === null ? `Sign in to send your ${n} saved answer${n === 1 ? "" : "s"}` : `${n} waiting to send`;
  };
  function queueAnswer(body) {
    const box = store.get("outbox", []);
    if (box.length >= 50) return false;
    store.set("outbox", [...box, { body, at: Date.now() }]);
    showOutbox();
    return true;
  }
  let flushing = false;
  async function flushOutbox() {
    if (flushing) return;
    flushing = true;
    let sent = 0, left = store.get("outbox", []).length;
    try {
      while (left-- > 0) {
        const item = store.get("outbox", [])[0];
        if (!item || navigator.onLine === false) break;
        const r = await api("/api/answer", { method: "POST", body: item.body });
        // Not signed in: the answer stays queued and goes after sign-in.
        if (r.status === 401) break;
        // 400 and 409 will never succeed (bad or closed sentence); 429 and the rest can wait.
        if (r.status >= 500) { const q = store.get("outbox", []); store.set("outbox", [...q.slice(1), q[0]]); continue; } // retry later, do not block the rest
        if (!r.ok && r.status !== 400 && r.status !== 409) break;
        store.set("outbox", store.get("outbox", []).slice(1));
        if (r.ok) sent++;
        showOutbox();
      }
    } catch {}
    flushing = false;
    if (sent) { status(`${sent} saved answer${sent === 1 ? "" : "s"} sent.`, true); refreshMe(); askName($("send")); }
  }
  window.addEventListener("online", flushOutbox);
  showOutbox();

  $("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const paite = $("paite").value.trim();
    if (!current) { next(); return; }
    if (!paite) { $("paite").focus(); return; }
    $("send").disabled = true; $("skip").disabled = true;
    const register = new FormData($("form")).get("register");
    const body = JSON.stringify({ sentenceId: current.id, paite, register, explanation: $("explanation").value.trim(), place: $("place").value.trim() });
    // No network: keep the answer on the phone and carry on as if it had gone.
    const saveOffline = () => {
      if (!queueAnswer(body)) { status("Too many answers are waiting on this phone. Connect to the internet so they can send."); $("send").disabled = false; $("skip").disabled = false; return; }
      status("Saved on this phone. It will send by itself when you are back online.", true);
      $("paite").value = ""; $("explanation").value = "";
      askName($("send"));
      next();
    };
    if (navigator.onLine === false) { saveOffline(); return; }
    try {
      const r = await api("/api/answer", { method: "POST", body });
      if (r.status === 401) { queueAnswer(body); $("paite").value = ""; $("explanation").value = ""; $("send").disabled = false; $("skip").disabled = false; return; } // no account yet: kept to send after sign-in
      if (r.status === 429) { status(tBoth("tooFast")); $("send").disabled = false; $("skip").disabled = false; return; }
      if (r.status === 400) { status("That answer could not be saved. Please check it and try again."); $("send").disabled = false; $("skip").disabled = false; return; }
      if (!r.ok && r.status !== 409) { status(tBoth("offline")); $("send").disabled = false; $("skip").disabled = false; return; }
      if (r.ok) {
        if (window.pdTrack) window.pdTrack("answer");
        welcomed();
        const n = store.get(todayKey(), 0) + 1;
        store.set(todayKey(), n); showToday(); refreshMe();
        document.dispatchEvent(new CustomEvent("paite:thread"));
        status(n % 5 === 0 ? tBoth("thanks") : "", true);
        askName($("send"));
      }
      if (r.status === 409) status("Someone just finished this sentence. Here is the next one.");
      $("paite").value = ""; $("explanation").value = "";
      next();
      if (r.ok) flushOutbox();
    } catch (err) {
      // fetch throws only when the network fails; a failed challenge or session is not that.
      if (!(err && (/^turnstile/.test(err.message) || err.message === "session"))) { saveOffline(); return; }
      status(tBoth("offline"));
      if (window.pdTrack) window.pdTrack("blocked", { path: "answer" });
      $("send").disabled = false; $("skip").disabled = false;
    }
  });

  // Give the Meaning: the page shows one word from the list, the contributor writes what it means.
  let meaningWord = null;
  const ms = (m, ok = false) => { $("m-status").innerHTML = m; $("m-status").className = "status " + (ok ? "ok" : m ? "err" : ""); };
  async function nextMeaning() {
    try {
      const r = await api("/api/word/next");
      if (r.status === 204) { meaningWord = null; $("m-word").textContent = t("noWord"); return; }
      if (!r.ok) { meaningWord = null; $("m-word").textContent = ""; return; }
      meaningWord = await r.json();
      $("m-word").textContent = meaningWord.paite;
    } catch { meaningWord = null; }
  }
  $("meaning-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const english = $("m-english").value.trim();
    if (!meaningWord) return;
    if (!english) { $("m-english").focus(); return; }
    $("m-send").disabled = true;
    try {
      const r = await api("/api/word/meaning", { method: "POST",
        body: JSON.stringify({ id: meaningWord.id, english, note: $("m-note").value.trim() }) });
      if (r.ok) { ms(tBoth("wordThanks"), true); $("meaning-form").reset(); refreshMe(); nextMeaning(); askName($("m-send")); }
      else ms(tBoth(r.status === 429 ? "tooFast" : "offline"));
    } catch { ms(tBoth("offline")); }
    $("m-send").disabled = false;
  });
  nextMeaning();

  // Same or Opposite: one word from the list; the contributor gives a Paite word that means the same or the opposite.
  let linkWord = null;
  const ls = (m, ok = false) => { $("l-status").innerHTML = m; $("l-status").className = "status " + (ok ? "ok" : m ? "err" : ""); };
  async function nextLink() {
    const card = $("link-form").closest("section");
    try {
      const r = await api("/api/link/next");
      if (r.status === 204) { linkWord = null; card.hidden = true; return; }
      if (!r.ok) { linkWord = null; $("l-word").textContent = ""; return; }
      linkWord = await r.json();
      card.hidden = false;
      $("l-word").textContent = linkWord.paite;
    } catch { linkWord = null; }
  }
  $("link-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const same = $("l-same").value.trim(), opposite = $("l-opposite").value.trim();
    if (!linkWord) return;
    if (!same && !opposite) { ls(tBoth("linkNeedOne")); return; }
    $("l-send").disabled = true;
    try {
      const r = await api("/api/link", { method: "POST", body: JSON.stringify({ id: linkWord.id, same, opposite }) });
      if (r.ok) { ls(tBoth("wordThanks"), true); $("link-form").reset(); refreshMe(); nextLink(); askName($("l-send")); }
      else ls(tBoth(r.status === 429 ? "tooFast" : "offline"));
    } catch { ls(tBoth("offline")); }
    $("l-send").disabled = false;
  });
  nextLink();

  $("word-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const w = (id) => $(id).value.trim(), ws = (m, ok = false) => { $("w-status").innerHTML = m; $("w-status").className = "status " + (ok ? "ok" : m ? "err" : ""); };
    if (!w("w-paite")) { $("w-paite").focus(); return; }
    if (!w("w-english")) { $("w-english").focus(); return; }
    $("w-send").disabled = true;
    try {
      const r = await api("/api/word", { method: "POST", body: JSON.stringify({ paite: w("w-paite"), english: w("w-english"), note: w("w-note") }) });
      if (r.ok) { ws(tBoth("wordThanks"), true); $("word-form").reset(); refreshMe(); askName($("w-send")); } else ws(tBoth(r.status === 429 ? "tooFast" : "offline"));
    } catch { ws(tBoth("offline")); }
    $("w-send").disabled = false;
  });

  // Proverbs and idioms: a whole saying pair, entered from either side. It waits for a reviewer.
  document.querySelectorAll("form.saying").forEach((form) => {
    const st = form.querySelector(".status"), btn = form.querySelector("button[type=submit]");
    const say = (m, ok = false) => { st.innerHTML = m; st.className = "status " + (ok ? "ok" : m ? "err" : ""); };
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(form).entries());
      const text = (k) => String(f[k] ?? "").trim();
      if (!text("paite")) { form.querySelector('[name="paite"]').focus(); return; }
      if (!text("english")) { form.querySelector('[name="english"]').focus(); return; }
      btn.disabled = true;
      try {
        const r = await api("/api/proverb/submit", { method: "POST", body: JSON.stringify({
          direction: form.dataset.dir, kind: f.kind, paite: text("paite"), english: text("english"),
          explainer: text("explainer"),
        }) });
        if (r.ok) { say(tBoth("sayingThanks"), true); form.reset(); refreshMe(); askName(btn); }
        else say(tBoth(r.status === 429 ? "tooFast" : "offline"));
      } catch { say(tBoth("offline")); }
      btn.disabled = false;
    });
  });

  $("skip").addEventListener("click", async () => {
    if (current) { try { await api("/api/skip", { method: "POST", body: JSON.stringify({ sentenceId: current.id }) }); } catch {} }
    $("explanation").value = "";
    status("");
    next();
  });

  async function feedback() {
    try {
      const { items: all } = await (await api("/api/feedback?after=0")).json();
      // Your Work lists every correction; the notice below is only for reviews not seen yet.
      document.dispatchEvent(new CustomEvent("paite:feedback", { detail: all }));
      const seen = store.get("fbSeen", 0), items = all.filter((i) => i.reviewId > seen);
      if (!items.length) return;
      const div = (cls, key, node) => {
        const d = document.createElement("div"); d.className = cls;
        if (key) { const l = document.createElement("small"); l.innerHTML = tBoth(key); d.append(l); }
        if (node) d.append(node);
        return d;
      };
      for (const it of items) {
        const li = document.createElement("li");
        li.append(div("en", null, it.english), div("", "yours", it.yours));
        if (it.result === "correct") li.append(div("ok", "correct", "✓"));
        else if (it.result === "retry") { const d = div("", null); d.innerHTML = tBoth("retry"); li.append(d); }
        else { const m = document.createElement("mark"); m.textContent = it.corrected; li.append(div("", it.result === "fixed" ? "corrected" : "other", m)); }
        if (it.note) li.append(div("", "note", it.note));
        // Sign the review: the contributor sees who read their sentence.
        if (it.reviewer) { const d = div("", "by"); const s = document.createElement("span"); s.textContent = "— " + it.reviewer; d.append(s); li.append(d); }
        $("fb-list").append(li);
      }
      $("fb-ok").onclick = () => { store.set("fbSeen", Math.max(...items.map((i) => i.reviewId))); $("feedback").hidden = true; };
      $("feedback").hidden = false;
    } catch {}
  }

  // "You: N" in each box. The counts are also kept for /proverbs, which has no session of its own.
  function showCounts(me) {
    const n = { sentences: me.total || 0, words: me.words || 0, meanings: me.meanings || 0, links: me.links || 0, sayings: me.sayings || 0, recordings: me.recordings || 0 };
    store.set("me", n);
    document.querySelectorAll("[data-you]").forEach((el) => { const v = n[el.dataset.you]; el.textContent = "You: " + v; el.hidden = !v; });
  }
  async function refreshMe() {
    try {
      const r = await api("/api/me");
      if (!r.ok) return;
      const me = await r.json();
      $("badge").textContent = me.badge || ""; $("badge").hidden = !me.badge;      showCounts(me);
      // mypuan.js weaves the personal shawl from these counts.
      document.dispatchEvent(new CustomEvent("paite:me", { detail: me }));
    } catch {}
  }

  async function showGoal() {
    try {
      const r = await fetch("/api/goal");
      if (!r.ok) return;
      const g = await r.json();
      $("goal-n").textContent = g.verified; $("goal-max").textContent = g.goal;
      $("goal-bar").setAttribute("aria-valuemax", g.goal); $("goal-bar").setAttribute("aria-valuenow", g.verified);
      $("goal-bar").firstChild.style.width = Math.min(100, Math.round((g.verified / g.goal) * 100)) + "%";
      $("goal").hidden = false;
    } catch {}
  }

  async function showContributorToday() {
    try {
      const r = await fetch("/api/today");
      if (r.status !== 200) return;
      const d = await r.json(), n = (k, one, many) => k ? `${k} ${k === 1 ? one : many}` : "";
      const what = [n(d.sentences, "sentence", "sentences"), n(d.words, "word", "words")].filter(Boolean).join(" and ");
      const verb = d.sentences ? (d.words ? "" : " verified") : " added";
      $("cotd-name").textContent = d.name;
      $("cotd-line").textContent = `${what}${verb} ${d.period === "week" ? "this week" : "yesterday"}. ${t("todayThanks")}`;
      $("cotd").hidden = false;
    } catch {}
  }

  showToday();
  showGoal();
  showContributorToday();
  next();
  refreshMe();
  feedback();
  flushOutbox();
  document.addEventListener("paite:refresh", refreshMe);
})();
