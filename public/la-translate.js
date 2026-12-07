// La Lehkhiak, public translating (src/songs.ts): suggest English for song lines. Sending needs an account (plan 043);
// a Turnstile check gives the phone's session, like Pau Upa. Suggestions wait for a reviewer. Text is set with textContent only.
(() => {
  const root = document.getElementById("la-tr");
  if (!root) return;
  const slug = root.dataset.slug, KEY = "pd:song:" + slug;
  const all = document.getElementById("tr-all"), status = document.getElementById("tr-status");
  const store = (k, v) => { try { if (v === undefined) return JSON.parse(localStorage.getItem(k)); localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } return null; };
  const phone = () => {
    let v = store("pd:phone");
    if (!v || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) { v = crypto.randomUUID(); store("pd:phone", v); }
    return v;
  };
  let tsId = null, waiter = null, session = null;
  const ready = new Promise((res) => { if (window.turnstile) res(); else window.onTurnstileLoad = res; });
  const token = () => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("turnstile timeout")), 15000);
    waiter = { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } };
    ready.then(() => {
      if (tsId === null) tsId = window.turnstile.render("#turnstile", { sitekey: document.documentElement.dataset.sitekey, appearance: "interaction-only", callback: (v) => waiter && waiter.resolve(v), "error-callback": () => waiter && waiter.reject(new Error("turnstile")) });
      else window.turnstile.reset(tsId);
    });
  });
  async function getSession() {
    if (session) return session;
    const r = await fetch("/api/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phoneId: phone(), turnstileToken: await token() }) });
    if (!r.ok) throw new Error("session");
    return (session = (await r.json()).session);
  }

  const mine = store(KEY) || {};
  const rows = [...root.querySelectorAll(".sl-line")].filter((r) => r.querySelector("textarea"));
  const note = (row, t) => { row.querySelector(".tr-st").textContent = t; };
  const shown = (row) => { const n = row.dataset.n; if (mine[n]) note(row, "You sent: " + mine[n]); };
  rows.forEach(shown);
  // Signed out: the send buttons give way to a sign-in card. A 401 "sign_in" from the server does the same.
  const gate = () => { rows.forEach((r) => { r.querySelector(".tr-send").hidden = true; }); all.hidden = true; const card = document.getElementById("tr-card") || root.insertBefore(Object.assign(document.createElement("div"), { id: "tr-card" }), root.querySelector(".sl-part")); if (window.pdSignInCard) window.pdSignInCard(card); };
  const go = () => window.pdAccountReady && window.pdAccountReady.then((a) => { if (a === null) gate(); });
  document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", go) : go();

  async function send(list, out) {
    const lines = list.map((r) => ({ n: Number(r.dataset.n), english: r.querySelector("textarea").value.trim() })).filter((l) => l.english);
    if (!lines.length) { out.textContent = "Please write some English first."; return; }
    out.textContent = "Sending…";
    try {
      const body = { song: slug, lines };
      const post = async () => fetch("/api/song/suggest", { method: "POST", headers: { "content-type": "application/json", "X-Session": await getSession() }, body: JSON.stringify(body) });
      let r = await post();
      if (r.status === 401) {
        const j = await r.clone().json().catch(() => ({}));
        if (j.error === "sign_in") { gate(); out.textContent = ""; return; }
        session = null; r = await post();
      }
      if (r.status === 409) { out.textContent = "This song is no longer open for translation."; return; }
      if (!r.ok) throw new Error("bad");
      for (const l of lines) mine[l.n] = l.english;
      store(KEY, mine);
      for (const row of list) { const t = row.querySelector("textarea"); if (t.value.trim()) { t.value = ""; shown(row); } }
      out.textContent = "Thanks! A reviewer will check it.";
    } catch { out.textContent = "Could not send. Check your internet and try again."; }
  }
  for (const row of rows) row.querySelector(".tr-send").addEventListener("click", () => send([row], row.querySelector(".tr-st")));
  all.addEventListener("click", () => send(rows.filter((r) => r.querySelector("textarea").value.trim()), status));
})();
