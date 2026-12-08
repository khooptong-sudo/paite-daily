// Mistakes welcome (/try). Text only ever goes in through textContent. Needs the account script (deferred).
document.addEventListener("DOMContentLoaded", () => {
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const account = () => (window.pdAccountReady ? window.pdAccountReady.catch(() => null) : Promise.resolve(null));
  const signIn = (box, msg) => { if (window.pdSignInCard) window.pdSignInCard(box, msg); else box.textContent = msg; };
  const st = $("try-st");

  // A simple word diff (longest common run of words): removed words struck, added words marked.
  const diff = (a, b) => {
    const x = a.split(/\s+/), y = b.split(/\s+/), n = x.length, m = y.length;
    const t = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i][j] = x[i] === y[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
    const out = []; let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && x[i] === y[j]) { out.push([" ", x[i]]); i++; j++; }
      else if (i < n && (j === m || t[i + 1][j] >= t[i][j + 1])) out.push(["-", x[i++]]);
      else out.push(["+", y[j++]]);
    }
    return out;
  };
  const marked = (p, a, b) => {
    for (const [k, w] of diff(a, b)) {
      if (k === "-") p.append(el("del", "", w)); else if (k === "+") p.append(el("ins", "", w)); else p.append(document.createTextNode(w));
      p.append(document.createTextNode(" "));
    }
  };
  const para = (cls, text, lang) => { const p = el("p", cls, text); if (lang) p.lang = lang; return p; };
  const group = (box, title, items, draw) => {
    if (!items.length) return;
    box.append(el("h3", "el-h", title));
    for (const it of items) { const d = el("div", "el-item"); draw(d, it); box.append(d); }
  };
  const said = (d, it) => { if (it.note) d.append(el("p", "tr-note", "A Paite speaker said: \u201C" + it.note + "\u201D")); };

  const loadMine = async () => {
    const a = await account();
    if (!a) return;
    let j; try { const r = await fetch("/api/try/mine", { credentials: "same-origin" }); if (!r.ok) return; j = await r.json(); } catch { return; }
    $("try-mail").hidden = !j.canEmail;
    const box = $("mine-list"); box.textContent = "";
    const sent = (d, it) => { d.append(para("el-by", it.english), para("el-t", it.attempt, "pck")); };
    group(box, "Waiting", j.items.filter((i) => i.status === "pending"), (d, it) => {
      sent(d, it);
      const b = el("button", "", "Withdraw"); b.type = "button";
      b.addEventListener("click", async () => { b.disabled = true; await fetch("/api/try/" + it.id + "/withdraw", { method: "POST", credentials: "same-origin" }); loadMine(); });
      d.append(b);
    });
    group(box, "Checked", j.items.filter((i) => i.status === "corrected"), (d, it) => {
      d.append(para("el-by", it.englishFinal || it.english));
      const p = el("p", "el-t tr-w"); p.lang = "pck"; marked(p, it.attempt, it.corrected); d.append(p); said(d, it);
    });
    group(box, "Right first time", j.items.filter((i) => i.status === "correct"), (d, it) => { d.append(para("el-by", it.englishFinal || it.english), para("el-t", it.attempt, "pck")); said(d, it); });
    group(box, "Not taken", j.items.filter((i) => i.status === "not_taken"), (d, it) => { sent(d, it); said(d, it); });
    $("mine").hidden = !j.items.length;
  };

  $("try-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector("button");
    btn.disabled = true; st.textContent = "Sending...";
    try {
      const r = await fetch("/api/try", { method: "POST", headers: { "content-type": "application/json" }, credentials: "same-origin",
        body: JSON.stringify({ english: $("try-en").value, attempt: $("try-pai").value, emailMe: $("try-email").checked }) });
      const j = await r.json().catch(() => ({}));
      if (r.status === 401) { signIn($("try-card"), "Sign in to send a try."); st.textContent = ""; }
      else if (r.ok) { $("try-en").value = ""; $("try-pai").value = ""; st.textContent = "Thank you. A Paite speaker will check it. You will find it under Your tries."; loadMine(); }
      else st.textContent = j.message || "Please write both lines.";
    } catch { st.textContent = "No connection. Please try again."; }
    btn.disabled = false;
  });

  account().then((a) => { if (a === null) signIn($("try-card"), "Sign in to send a try."); });
  loadMine();
  fetch("/api/try/recent").then((r) => (r.ok ? r.json() : null)).then((j) => {
    if (!j || !j.items.length) return;
    const box = $("recent-list");
    for (const it of j.items) {
      const d = el("div", "el-item"), p = el("p", "el-t tr-w"); p.lang = "pck"; marked(p, it.attempt, it.corrected); d.append(p, el("p", "tr-note", "\u201C" + it.note + "\u201D")); box.append(d);
    }
    $("recent").hidden = false;
  }).catch(() => {});
});
