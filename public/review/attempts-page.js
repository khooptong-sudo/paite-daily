const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const post = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
let last = null;
async function load() {
  let r;
  try { r = await fetch("/review/api/attempts/queue"); } catch { $("queue").textContent = "Could not load."; return; }
  if (r.status === 401) { location.replace("/review/login"); return; }
  if (!r.ok) { $("queue").textContent = "Sign in as a reviewer to see this."; return; }
  const j = await r.json();
  $("queue").textContent = j.waiting ? j.waiting + " waiting" : "Nothing waiting. Thank you.";
  const list = $("list"); list.textContent = "";
  for (const it of j.items) list.append(card(it));
}
function field(c, label, value, lang) {
  const l = el("label", "", label), i = el("input"); i.type = "text"; i.maxLength = 300; i.value = value; if (lang) i.lang = lang; l.append(i); c.append(l); return i;
}
function card(it) {
  const c = el("section", "oh");
  const en = field(c, "English (fix typos only)", it.english);
  c.append(el("p", "meta", "The learner wrote:"), el("p", "", it.attempt));
  c.querySelector("p:last-child").lang = "pck";
  const fix = field(c, "Corrected Paite", it.attempt, "pck");
  const nl = el("label", "", "Note: why (kind, short)"), note = el("textarea"); note.rows = 2; note.maxLength = 500; nl.append(note); c.append(nl);
  const row = el("div", "row3");
  for (const [label, action, cls] of [["Save correction", "correct", "primary"], ["It is right", "right", ""], ["Not taken", "not_taken", ""]]) {
    const b = el("button", cls, label); b.type = "button";
    b.onclick = async () => {
      const bs = row.querySelectorAll("button"); bs.forEach((x) => (x.disabled = true));
      try {
        const r = await post("/review/api/attempts/decide", { id: it.id, action, corrected: fix.value, english: en.value, note: note.value });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) { $("status").textContent = j.message || "Could not save. Try again."; bs.forEach((x) => (x.disabled = false)); return; }
        last = it.id; $("undo").hidden = false; $("status").textContent = "Saved."; c.remove();
      } catch { bs.forEach((x) => (x.disabled = false)); $("status").textContent = "Could not save. Try again."; }
    };
    row.append(b);
  }
  c.append(row);
  return c;
}
$("undo").onclick = async () => {
  if (!last) return;
  const r = await post("/review/api/attempts/undo", { id: last });
  const j = await r.json().catch(() => ({}));
  $("status").textContent = r.ok ? "Undone. It is back in the queue." : j.message || "Nothing to undo.";
  last = null; $("undo").hidden = true; load();
};
load();
