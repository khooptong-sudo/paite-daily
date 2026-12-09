// Paite words for new things (/new-words). Text only ever goes in through textContent. Needs the account script (deferred).
document.addEventListener("DOMContentLoaded", () => {
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const account = () => (window.pdAccountReady ? window.pdAccountReady.catch(() => null) : Promise.resolve(null));
  const signIn = (box, msg) => { if (window.pdSignInCard) window.pdSignInCard(box, msg); else box.textContent = msg; };
  const st = $("nw-st");
  let things = [], signedIn = false;
  const opened = new Set();

  const send = async (path, body, method) => {
    const r = await fetch(path, { method: method || "POST", headers: { "content-type": "application/json" }, credentials: "same-origin", body: JSON.stringify(body) });
    return { r, j: await r.json().catch(() => ({})) };
  };
  // Runs one action; a 401 shows the sign-in card in `box`. Returns true when it worked.
  const act = async (box, path, body, method) => {
    st.textContent = "";
    try {
      const { r, j } = await send(path, body, method);
      if (r.status === 401) { signIn(box, "Sign in to take part."); return false; }
      if (!r.ok) { st.textContent = j.message || "Please check what you wrote."; return false; }
      return true;
    } catch { st.textContent = "No connection. Please try again."; return false; }
  };

  const card = (t) => {
    const c = el("section", "nw-card"); c.setAttribute("aria-label", t.english);
    c.append(el("h3", "", t.english));
    if (t.note) c.append(el("p", "nw-hint", t.note));
    if (t.picture) { const im = el("img", "nw-pic"); im.src = "/img/nw/" + t.picture; im.alt = t.english; im.loading = "lazy"; c.append(im); }
    const slot = el("div");
    for (const p of t.proposals) {
      const row = el("div", "nw-p"), left = el("div"), w = el("p", "el-t", p.paite); w.lang = "pck";
      if (p.recommended) w.append(el("span", "nw-badge", "Recommended"));
      left.append(w);
      if (p.why) left.append(el("p", "el-by", p.why));
      if (p.name) left.append(el("p", "el-by", "Proposed by " + p.name));
      const b = el("button", "", (p.myVote ? "Voted" : "Vote") + " \u00B7 " + p.votes); b.type = "button";
      b.setAttribute("aria-pressed", p.myVote ? "true" : "false");
      b.setAttribute("aria-label", (p.myVote ? "Remove your vote for " : "Vote for ") + p.paite + ", " + p.votes + " votes");
      if (p.mine) { b.disabled = true; b.textContent = "Yours \u00B7 " + p.votes; }
      b.addEventListener("click", async () => { b.disabled = true; if (await act(slot, "/api/new-words/vote", { proposalId: p.id }, p.myVote ? "DELETE" : "POST")) load(); else b.disabled = false; });
      row.append(left, b); c.append(row);
    }
    const d = el("details"); d.open = opened.has(t.id);
    d.addEventListener("toggle", () => { if (d.open) opened.add(t.id); else opened.delete(t.id); });
    d.append(el("summary", "", "Propose a word"));
    const f = el("form", "el-form"); f.autocomplete = "off";
    const l1 = el("label", "el-l", "Your word in Paite"), i1 = el("input"); i1.type = "text"; i1.lang = "pck"; i1.maxLength = 60; i1.required = true; i1.id = "nw-p-" + t.id; l1.htmlFor = i1.id;
    const l2 = el("label", "el-l", "How is it made, or what does it mean? (optional)"), i2 = el("input"); i2.type = "text"; i2.maxLength = 300; i2.id = "nw-w-" + t.id; l2.htmlFor = i2.id;
    const l3 = el("label", "el-opt"), i3 = el("input"); i3.type = "checkbox"; i3.checked = true; l3.append(i3, el("span", "", "Show my name"));
    const go = el("button", "el-go", "Send"); go.type = "submit";
    f.append(l1, i1, l2, i2, l3, go);
    f.addEventListener("submit", async (e) => {
      e.preventDefault(); go.disabled = true; st.textContent = "";
      try {
        const { r, j } = await send("/api/new-words/propose", { thingId: t.id, paite: i1.value, why: i2.value, showName: i3.checked });
        if (r.status === 401) signIn(slot, "Sign in to propose a word.");
        else if (r.ok) { i1.value = ""; i2.value = ""; opened.delete(t.id); st.textContent = "Thank you. A reviewer will check it. You will find it under Yours."; load(); loadMine(); }
        else st.textContent = j.message || "Please write a word.";
      } catch { st.textContent = "No connection. Please try again."; }
      go.disabled = false;
    });
    d.append(f); c.append(d);
    for (const m of t.comments || []) {
      const p = el("p", "nw-cm el-by", m.body);
      if (m.name) p.append(" \u2014 " + m.name);
      if (m.pending) { p.append(" (Waiting for a reviewer) "); const w = el("button", "", "Withdraw"); w.type = "button"; w.addEventListener("click", async () => { w.disabled = true; await fetch("/api/new-words/comment/" + m.id + "/withdraw", { method: "POST", credentials: "same-origin" }); load(); loadMine(); }); p.append(w); }
      c.append(p);
    }
    const dc = el("details"); dc.append(el("summary", "", "Add a comment"));
    const fc = el("form", "el-form"); fc.autocomplete = "off";
    const lc = el("label", "el-l", "Your comment"), ic = el("textarea"); ic.rows = 3; ic.minLength = 2; ic.maxLength = 500; ic.required = true; ic.id = "nw-c-" + t.id; lc.htmlFor = ic.id;
    const ln = el("label", "el-opt"), sn = el("input"); sn.type = "checkbox"; ln.append(sn, el("span", "", "Show my name"));
    const gc = el("button", "el-go", "Send"); gc.type = "submit";
    fc.append(lc, ic, ln, gc);
    fc.addEventListener("submit", async (e) => {
      e.preventDefault(); gc.disabled = true; st.textContent = "";
      if (await act(slot, "/api/new-words/comment", { thingId: t.id, body: ic.value, showName: sn.checked })) { ic.value = ""; st.textContent = "Thank you. A reviewer will check it before others see it."; load(); loadMine(); }
      gc.disabled = false;
    });
    dc.append(fc);
    const dp = el("details"); dp.append(el("summary", "", "Add a picture"));
    const fp = el("form", "el-form"); fp.autocomplete = "off";
    const lp = el("label", "el-l", "A picture of it (JPEG, PNG or WebP, up to 2 MB)"), ip = el("input"); ip.type = "file"; ip.accept = "image/jpeg,image/png,image/webp"; ip.required = true; ip.id = "nw-i-" + t.id; lp.htmlFor = ip.id;
    const lr = el("label", "el-opt"), rp = el("input"); rp.type = "checkbox"; rp.required = true; lr.append(rp, el("span", "", "I took this picture, or it is free to use"));
    const gp = el("button", "el-go", "Send"); gp.type = "submit";
    fp.append(lp, ip, lr, gp);
    fp.addEventListener("submit", async (e) => {
      e.preventDefault(); const file = ip.files && ip.files[0]; if (!file) return;
      gp.disabled = true; st.textContent = "";
      try {
        const r = await fetch("/api/new-words/picture?thingId=" + t.id + "&rights=" + (rp.checked ? 1 : 0), { method: "POST", credentials: "same-origin", headers: { "content-type": file.type || "application/octet-stream" }, body: file });
        const j = await r.json().catch(() => ({}));
        if (r.status === 401) signIn(slot, "Sign in to add a picture.");
        else if (r.ok) { ip.value = ""; rp.checked = false; st.textContent = "Thank you. A reviewer will check it before others see it."; loadMine(); }
        else st.textContent = j.message || "We could not take that picture.";
      } catch { st.textContent = "No connection. Please try again."; }
      gp.disabled = false;
    });
    dp.append(fp);
    c.append(dc, dp, slot);
    return c;
  };

  const render = () => {
    const q = $("nw-q").value.trim().toLowerCase(), box = $("nw-list"); box.textContent = "";
    const shown = things.filter((t) => !q || t.english.toLowerCase().includes(q) || t.proposals.some((p) => p.paite.toLowerCase().includes(q)));
    for (const t of shown) box.append(card(t));
    if (!shown.length) box.append(el("p", "el-note", things.length ? "Nothing matches. You can suggest it below." : "No things yet."));
  };
  const load = async () => {
    try { const r = await fetch("/api/new-words", { credentials: "same-origin" }); if (!r.ok) throw 0; const j = await r.json(); things = j.things; signedIn = j.signedIn; render(); }
    catch { st.textContent = "Could not load. Please try again."; }
  };

  const LABEL = { pending: "Waiting for review", open: "Live", recommended: "Recommended", rejected: "Not taken", closed: "Closed" };
  const loadMine = async () => {
    const a = await account();
    if (!a) return;
    let j; try { const r = await fetch("/api/new-words/mine", { credentials: "same-origin" }); if (!r.ok) return; j = await r.json(); } catch { return; }
    const box = $("mine-list"); box.textContent = "";
    const line = (title, text, it, lang) => {
      const d = el("div", "el-item"); d.append(el("p", "el-by", title)); const p = el("p", "el-t", text); if (lang) p.lang = lang; d.append(p);
      d.append(el("p", "el-by", LABEL[it.status] || it.status));
      if (it.status === "rejected" && it.reviewNote) d.append(el("p", "el-by", "A reviewer said: \u201C" + it.reviewNote + "\u201D"));
      return d;
    };
    for (const it of j.proposals) {
      const d = line(it.english, it.paite, it, "pck");
      if (it.status === "pending" || it.status === "open") {
        const b = el("button", "", "Withdraw"); b.type = "button";
        b.addEventListener("click", async () => { b.disabled = true; await fetch("/api/new-words/" + it.id + "/withdraw", { method: "POST", credentials: "same-origin" }); load(); loadMine(); });
        d.append(b);
      }
      box.append(d);
    }
    for (const it of j.things) box.append(line("Thing you suggested", it.english, it));
    const gone = (kind, it, d) => {
      if (it.status === "pending" || it.status === "open") {
        const b = el("button", "", "Withdraw"); b.type = "button";
        b.addEventListener("click", async () => { b.disabled = true; await fetch("/api/new-words/" + kind + "/" + it.id + "/withdraw", { method: "POST", credentials: "same-origin" }); load(); loadMine(); });
        d.append(b);
      }
      box.append(d);
    };
    for (const it of j.comments || []) gone("comment", it, line("Your comment on " + it.english, it.body, it));
    for (const it of j.pictures || []) gone("picture", it, line("Your picture of " + it.english, "Picture", it));
    $("mine").hidden = !j.proposals.length && !j.things.length && !(j.comments || []).length && !(j.pictures || []).length;
  };

  $("nw-q").addEventListener("input", render);
  $("nw-thing").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector("button"); btn.disabled = true;
    if (await act($("nw-card"), "/api/new-words/thing", { english: $("nw-en").value, note: $("nw-hint").value })) {
      $("nw-en").value = ""; $("nw-hint").value = ""; st.textContent = "Thank you. A reviewer will check it. You will find it under Yours."; loadMine();
    }
    btn.disabled = false;
  });
  load();
  loadMine();
});
