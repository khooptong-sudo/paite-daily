// My Reviews (/review/mine): everything this reviewer decided, in every lane, with edit, private notes and undo.
// Every string goes in through textContent only.
(() => {
  const list = document.getElementById("list"), count = document.getElementById("count"), moreBtn = document.getElementById("more");
  const filter = document.getElementById("kind");
  let before = null, shown = 0;
  const seen = new Set();

  const KIND = { sentence: "Sentence", saying: "Pau Upa", word: "Word", link: "Word link", recording: "Recording", wordrec: "Word recording",
    oral: "Oral history", elderq: "Elder question", elderans: "Elder answer", attempt: "Learner attempt", nwthing: "New word thing", nwproposal: "New word proposal", wiki: "Wiki source", writing: "Laikung Pa'n", song: "Song line", dictfix: "Dictionary fix" };
  const DECISION = { accept: "Accepted", accepted: "Accepted", approved: "Approved", published: "Published", applied: "Applied", used: "Used",
    reject: "Rejected", open: "Opened", closed: "Closed", rejected: "Rejected", dismissed: "Dismissed", retire: "Retired", withdrawn: "Withdrawn", variant: "Kept as variant", translated: "Translated" };
  const GOOD = /^(accept|accepted|approved|published|applied|used|open)$/, BAD = /^(reject|rejected|dismissed|retire|withdrawn)$/;
  const NOTE_KINDS = ["saying", "recording", "wordrec", "oral", "elderq", "elderans", "attempt", "nwthing", "nwproposal", "writing", "song"];

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const when = (s) => { const d = new Date(String(s).replace(" ", "T") + "Z"); return isNaN(d) ? s : d.toLocaleString([], { dateStyle: "medium", timeStyle: "short" }); };
  const safeHref = (h) => (typeof h === "string" && h.startsWith("/") && !h.startsWith("//") ? h : null);
  async function post(path, body) {
    const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.message || j.reason || j.error || "Error " + r.status);
    return j;
  }
  const btn = (text, cls) => { const b = el("button", cls, text); b.type = "button"; return b; };

  function noteRow(n, msg) {
    const d = el("div", "mr-n", n.body);
    const s = el("small", null, when(n.at));
    const del = btn("Delete");
    del.onclick = async () => {
      if (!confirm("Delete this note?")) return;
      try { await post("/review/api/mine/note/delete", { id: n.id }); d.remove(); } catch (e) { msg.textContent = e.message; }
    };
    s.append(del); d.append(s);
    return d;
  }

  function render(it) {
    const c = el("article", "mr" + (it.undone ? " undone" : ""));
    c.dataset.kind = it.kind;
    const head = el("div", "mr-head");
    const dec = it.decision;
    head.append(el("span", "mr-kind", KIND[it.kind] || it.kind),
      el("span", "mr-tag " + (GOOD.test(dec) ? "good" : BAD.test(dec) ? "bad" : "mid"), DECISION[dec] || dec), el("span", null, when(it.at)));
    if (it.published) head.append(el("span", null, "In the dataset"));
    if (it.edited) head.append(el("span", null, "Edited"));
    if (it.undone) head.append(el("span", null, "Undone"));
    c.append(head);
    c.append(el("p", "mr-en", it.title || ""));
    const pai = el("p", "mr-pai", it.text || ""); if (it.text) c.append(pai);
    if (it.kind === "sentence" && it.decision === "accept" && it.answerPaite && it.answerPaite !== it.text) c.append(el("p", "mr-orig", "Contributor wrote: " + it.answerPaite));
    const noteP = el("p", "mr-note", it.note ? "Review note: " + it.note : ""); c.append(noteP);
    const msg = el("p", "mr-msg"); msg.setAttribute("role", "status");
    const notes = el("div", "mr-notes"); c.append(notes);
    (it.notes || []).forEach((n) => notes.append(noteRow(n, msg)));

    const acts = el("div", "mr-acts");
    const canEdit = !it.undone && (it.kind === "sentence" || NOTE_KINDS.includes(it.kind));
    if (canEdit) {
      const editB = btn(it.kind === "sentence" ? "Edit review" : "Edit review note");
      acts.append(editB);
      editB.onclick = () => {
        if (c.querySelector("form.mr-edit")) return;
        const f = el("form", "mr-edit");
        let ta = null, reg = null;
        if (it.kind === "sentence" && it.decision === "accept") {
          const l = el("label", null, "Paite line"); ta = el("textarea"); ta.rows = 2; ta.maxLength = 300; ta.value = it.text || ""; l.append(ta); f.append(l);
          const l2 = el("label", null, "Register"); reg = el("select");
          ["both", "spoken", "written"].forEach((v) => { const o = el("option", null, v); o.value = v; reg.append(o); });
          reg.value = it.register || "both"; l2.append(reg); f.append(l2);
        }
        const l3 = el("label", null, "Review note"); const nt = el("textarea"); nt.rows = 2; nt.maxLength = it.kind === "sentence" ? 300 : 500; nt.value = it.note || ""; l3.append(nt); f.append(l3);
        const row = el("div", "mr-acts"); const save = el("button", "primary", "Save"); save.type = "submit";
        const cancel = btn("Cancel"); cancel.onclick = () => f.remove();
        row.append(save, cancel); f.append(row);
        f.onsubmit = async (e) => {
          e.preventDefault(); save.disabled = true;
          try {
            let j;
            if (it.kind === "sentence") {
              const body = { reviewId: it.id, note: nt.value };
              if (ta) { body.finalPaite = ta.value; body.register = reg.value; }
              j = await post("/review/api/mine/edit", body);
              if (ta) { it.text = ta.value.trim(); it.register = reg.value; pai.textContent = it.text; if (!pai.isConnected) c.querySelector(".mr-en").after(pai); }
            } else {
              j = await post("/review/api/mine/review-note", { kind: it.kind, id: it.id, note: nt.value });
            }
            it.note = nt.value.trim(); noteP.textContent = it.note ? "Review note: " + it.note : "";
            if (j.changed && !it.edited) { it.edited = true; head.append(el("span", null, "Edited")); }
            msg.textContent = j.changed ? (it.published && ta ? "Saved. The dataset gets the correction tonight." : "Saved.") : "Nothing changed.";
            f.remove();
          } catch (err) { msg.textContent = err.message; save.disabled = false; }
        };
        acts.after(f); (ta || nt).focus();
      };
    }

    const noteB = btn("Add a note");
    acts.append(noteB);
    noteB.onclick = () => {
      if (c.querySelector("form.mr-addnote")) return;
      const f = el("form", "mr-addnote");
      const t = el("textarea"); t.rows = 3; t.maxLength = 1000; t.placeholder = "A note for yourself about this review";
      const row = el("div", "mr-acts"); const save = el("button", "primary", "Save note"); save.type = "submit";
      const cancel = btn("Cancel"); cancel.onclick = () => f.remove();
      row.append(save, cancel); f.append(t, row);
      f.onsubmit = async (e) => {
        e.preventDefault(); save.disabled = true;
        try { const j = await post("/review/api/mine/note", { kind: it.kind, id: it.id, body: t.value }); notes.append(noteRow(j.note, msg)); f.remove(); msg.textContent = ""; }
        catch (err) { msg.textContent = err.message; save.disabled = false; }
      };
      acts.after(f); t.focus();
    };

    if (it.undo && !it.undone) {
      const undoB = btn("Undo review");
      undoB.onclick = async () => {
        if (!confirm("Undo this review? It goes back to the review queue.")) return;
        undoB.disabled = true;
        try { await post(it.undo.path, it.undo.body); it.undone = true; c.classList.add("undone"); acts.remove(); head.append(el("span", null, "Undone")); }
        catch (err) {
          undoB.disabled = false;
          const why = { exported: "It is already in the dataset.", not_latest: "A newer review of it came after yours.", nothing_to_undo: "There is nothing left to undo." }[err.message];
          msg.textContent = "Could not undo. " + (why || err.message);
        }
      };
      acts.append(undoB);
    }
    const view = safeHref(it.view), open = safeHref(it.open);
    if (view) { const a = el("a", null, "See it on the site"); a.href = view; acts.append(a); }
    if (open) { const a = el("a", null, "Open its review page"); a.href = open; acts.append(a); }
    c.append(acts, msg);
    return c;
  }

  function applyFilter() {
    const k = filter.value;
    list.querySelectorAll(".mr").forEach((c) => { c.hidden = !!k && c.dataset.kind !== k; });
  }

  async function load() {
    moreBtn.disabled = true;
    const r = await fetch("/review/api/mine" + (before ? "?before=" + encodeURIComponent(before) : ""));
    if (r.status === 401) { location.replace("/signin?next=" + encodeURIComponent(location.pathname)); return; }
    if (!r.ok) { count.textContent = "Could not load your reviews."; moreBtn.disabled = false; return; }
    const j = await r.json();
    for (const it of j.items) {
      const key = it.kind + ":" + it.id;
      if (seen.has(key)) continue;
      seen.add(key); shown++;
      list.append(render(it));
    }
    count.textContent = shown ? shown + (j.more ? "+" : "") + " reviews." : "You have not reviewed anything yet.";
    // A page that brought nothing new means every row left shares the cursor's second: stop there.
    const stuck = j.more && j.more === before;
    before = stuck ? null : j.more;
    moreBtn.hidden = !before; moreBtn.disabled = false;
    applyFilter();
  }
  filter.onchange = applyFilter;
  moreBtn.onclick = load;
  load();
})();
