const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const post = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const HELP = {
  q: "Open a question only if it is safe and makes sense to a Paite speaker. Reject anything with contact details, personal attacks or requests to meet. Add a short note when you reject.",
  a: "Play the whole answer. Type the Paite you hear (start from the elder's own text if there is one), then accept or reject. Nothing is shown to the public until you accept.",
};
const CHOICE = { open: "Public + open dataset (CC BY 4.0)", wiki: "Public on this site only, not in datasets" };
let tab = "q", last = null;
async function load() {
  $("tab-q").setAttribute("aria-pressed", String(tab === "q")); $("tab-a").setAttribute("aria-pressed", String(tab === "a"));
  $("help").textContent = HELP[tab];
  let r;
  try { r = await fetch(tab === "q" ? "/review/api/elder/questions" : "/review/api/elder/answers"); } catch { $("queue").textContent = "Could not load."; return; }
  if (r.status === 401) { location.replace("/review/login"); return; }
  if (!r.ok) { $("queue").textContent = "Sign in as a reviewer to see this."; return; }
  const j = await r.json();
  $("queue").textContent = j.waiting ? j.waiting + " waiting" : "Nothing waiting. Thank you.";
  const list = $("list"); list.textContent = "";
  for (const it of j.items) list.append(tab === "q" ? question(it) : answer(it));
}
function buttons(c, it, kind, extra) {
  const note = el("input"); note.maxLength = 300; note.placeholder = "Note (optional)"; note.setAttribute("aria-label", "Note");
  const row = el("div", "row3");
  for (const [label, decision, cls] of extra) {
    const b = el("button", cls, label); b.type = "button";
    b.onclick = async () => {
      const bs = row.querySelectorAll("button"); bs.forEach((x) => (x.disabled = true));
      try {
        const body = { id: it.id, decision, note: note.value };
        if (kind === "answers") body.transcript = c.querySelector("textarea[data-t]").value;
        const r = await post(`/review/api/elder/${kind}/decide`, body);
        if (r.status === 409) { $("status").textContent = "This is your own submission. Another reviewer will check it."; bs.forEach((x) => (x.disabled = false)); return; }
        if (!r.ok) { const j = await r.json().catch(() => ({})); $("status").textContent = j.message || "Could not save. Try again."; bs.forEach((x) => (x.disabled = false)); return; }
        last = { kind, id: it.id }; $("undo").hidden = false; $("status").textContent = "Saved."; c.remove();
      } catch { bs.forEach((x) => (x.disabled = false)); $("status").textContent = "Could not save. Try again."; }
    };
    row.append(b);
  }
  c.append(note, row);
}
function question(it) {
  const c = el("section", "oh");
  c.append(el("p", "", it.text));
  buttons(c, it, "questions", [["Open to elders", "open", "primary"], ["Reject", "reject", ""]]);
  return c;
}
function answer(it) {
  const c = el("section", "oh");
  c.append(el("p", "", "Question: " + it.question));
  c.append(el("p", "meta", `Choice: ${CHOICE[it.choice]} · name ${it.showName ? "shown (" + it.name + ")" : "hidden: shown as a Paite speaker"} · ${Math.round(it.durationMs / 1000)} s`));
  const au = el("audio"); au.controls = true; au.preload = "none"; au.src = `/review/api/elder/audio?id=${it.id}`; c.append(au);
  if (it.draft) c.append(el("p", "meta", "The elder typed: " + it.draft));
  const t = el("textarea"); t.rows = 3; t.maxLength = 2000; t.lang = "pck"; t.dataset.t = "1"; t.placeholder = "Paite transcript"; t.setAttribute("aria-label", "Paite transcript"); t.value = it.transcript || it.draft || "";
  const save = el("button", "", "Save transcript"); save.type = "button";
  save.onclick = async () => { $("status").textContent = (await post("/review/api/elder/answers/edit", { id: it.id, transcript: t.value })).ok ? "Saved." : "Could not save."; };
  c.append(t, save);
  buttons(c, it, "answers", [["Accept", "accept", "primary"], ["Reject", "reject", ""]]);
  return c;
}
$("tab-q").onclick = () => { tab = "q"; load(); };
$("tab-a").onclick = () => { tab = "a"; load(); };
$("undo").onclick = async () => {
  if (!last) return;
  const r = await post(`/review/api/elder/${last.kind}/undo`, { id: last.id });
  $("status").textContent = r.ok ? "Undone. It is back in the queue." : "Nothing to undo.";
  last = null; $("undo").hidden = true; load();
};
load();
