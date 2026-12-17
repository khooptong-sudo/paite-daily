const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const post = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
async function run(path, body, btns) {
  btns.forEach((x) => (x.disabled = true));
  try {
    const r = await post(path, body), j = await r.json().catch(() => ({}));
    if (r.ok) { $("status").textContent = "Saved."; load(); return; }
    $("status").textContent = j.message || "Could not save. Try again.";
  } catch { $("status").textContent = "Could not save. Try again."; }
  btns.forEach((x) => (x.disabled = false));
}
function deciding(c, base, id, actions) {
  const nl = el("label", "", "Note (needed to reject)"), note = el("textarea"); note.rows = 2; note.maxLength = 500; nl.append(note); c.append(nl);
  const row = el("div", "row3");
  for (const [label, action, cls] of actions) {
    const b = el("button", cls, label); b.type = "button";
    b.onclick = () => run(base, { id, action, note: note.value }, [...row.querySelectorAll("button")]);
    row.append(b);
  }
  c.append(row);
}
async function load() {
  let r;
  try { r = await fetch("/review/api/new-words/queue"); } catch { $("queue").textContent = "Could not load."; return; }
  if (r.status === 401) { location.replace("/review/login"); return; }
  if (!r.ok) { $("queue").textContent = "Sign in as a reviewer to see this."; return; }
  const j = await r.json();
  $("queue").textContent = j.waiting ? j.waiting + " waiting" : "Nothing waiting. Thank you.";
  $("things").textContent = ""; $("props").textContent = ""; $("cands").textContent = ""; $("cms").textContent = ""; $("pics").textContent = "";
  for (const t of j.things) {
    const c = el("section", "oh"); c.append(el("p", "", t.english)); if (t.note) c.append(el("p", "meta", t.note));
    deciding(c, "/review/api/new-words/thing/decide", t.id, [["Open it", "open", "primary"], ["Reject", "reject", ""]]);
    $("things").append(c);
  }
  for (const p of j.proposals) {
    const c = el("section", "oh"); c.append(el("p", "meta", p.english)); const w = el("p", "", p.paite); w.lang = "pck"; c.append(w); if (p.why) c.append(el("p", "meta", p.why));
    deciding(c, "/review/api/new-words/proposal/decide", p.id, [["Open it", "open", "primary"], ["Reject", "reject", ""]]);
    $("props").append(c);
  }
  const extra = (box, base, it, actions, undoable) => {
    const c = el("section", "oh"); c.append(el("p", "meta", it.english + (it.status === "pending" ? "" : " (" + it.status + ")")));
    if (it.body) c.append(el("p", "", it.body));
    if (base.includes("picture")) { const im = el("img"); im.alt = it.english; im.style.maxWidth = "240px"; im.src = "/review/api/new-words/pictures/" + it.id + "/image"; if (it.status !== "rejected") c.append(im); }
    if (it.status === "pending") deciding(c, base + "/decide", it.id, actions);
    else if (undoable) { const b = el("button", "", "Undo"); b.type = "button"; b.onclick = () => run(base + "/undo", { id: it.id }, [b]); c.append(b); }
    box.append(c);
  };
  for (const m of j.comments || []) extra($("cms"), "/review/api/new-words/comment", m, [["Approve", "open", "primary"], ["Reject", "reject", ""]], true);
  for (const m of j.pictures || []) extra($("pics"), "/review/api/new-words/picture", m, [["Approve", "open", "primary"], ["Reject", "reject", ""]], m.status === "open");
  if (!(j.comments || []).length) $("cms").append(el("p", "meta", "No comments."));
  if (!(j.pictures || []).length) $("pics").append(el("p", "meta", "No pictures."));
  const by = new Map();
  for (const p of j.candidates) { if (!by.has(p.thingId)) by.set(p.thingId, { english: p.english, ps: [] }); by.get(p.thingId).ps.push(p); }
  for (const [, g] of by) {
    const c = el("section", "oh"); c.append(el("p", "", g.english));
    for (const p of g.ps) {
      const row = el("div", "row3"), w = el("span", "", p.paite + " (" + p.votes + " votes)"); w.lang = "pck";
      const b = el("button", p.status === "recommended" ? "" : "primary", p.status === "recommended" ? "Undo recommend" : "Recommend"); b.type = "button";
      b.onclick = () => run(p.status === "recommended" ? "/review/api/new-words/proposal/undo" : "/review/api/new-words/recommend", { id: p.id }, [b]);
      row.append(w, b); c.append(row);
      if (p.why) c.append(el("p", "meta", p.why));
    }
    $("cands").append(c);
  }
  if (!by.size) $("cands").append(el("p", "meta", "No open words yet."));
}
load();
