import { locate, fmtTime } from "/record/oralcore.js";
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const post = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const CHOICE = { open: "Public + open dataset (CC BY 4.0)", wiki: "Public on Paite Wiki only, not in datasets", archive: "Archive only, never public" };
let last = null;
async function load() {
  let r;
  try { r = await fetch("/review/api/oral"); } catch { $("queue").textContent = "Could not load."; return; }
  if (r.status === 401) { location.replace("/review/login"); return; }
  if (!r.ok) { $("queue").textContent = "Sign in as a reviewer to see recordings."; return; }
  const j = await r.json();
  $("queue").textContent = j.waiting ? j.waiting + " waiting" : "Nothing waiting. Thank you.";
  const list = $("list"); list.textContent = "";
  for (const it of j.items) list.append(card(it));
}
function card(it) {
  const c = el("section", "oh");
  c.append(el("p", "", (it.speaker || "No name given") + (it.showName ? " (name shown)" : " (name hidden: shown as a Paite elder)") + (it.village ? " · " + it.village : "")),
    el("p", "meta", [it.clan && "Clan " + it.clan, it.birthYear && "born " + it.birthYear, it.place && "at " + it.place, "language " + it.language, "recorded by " + it.interviewer, fmtTime(it.durationMs || 0)].filter(Boolean).join(" · ")),
    el("p", "", "Elder's choice: " + CHOICE[it.choice]));
  const audio = el("audio"); audio.controls = true; audio.preload = "none";
  const durations = it.segments.map((s) => s.durationMs);
  let at = 0, pending = 0;
  const play = (i, ms, go) => { at = i; pending = ms; audio.src = `/review/api/oral/audio?id=${it.id}&n=${it.segments[i].n}`; audio.load(); if (go) audio.play().catch(() => {}); };
  audio.onloadedmetadata = () => { if (pending) { audio.currentTime = pending / 1000; pending = 0; } };
  audio.onended = () => { if (at + 1 < it.segments.length) play(at + 1, 0, true); };
  if (it.segments.length) play(0, 0, false);
  c.append(audio, el("p", "meta", it.segments.length + " part" + (it.segments.length === 1 ? "" : "s")));
  const marks = it.marks.map((m) => ({ ...m }));
  const ul = el("ul", "marks");
  for (const m of marks) {
    const li = el("li"), go = el("button", "", fmtTime(m.ms)), t = el("input"); go.type = "button"; t.value = m.label; t.maxLength = 120;
    go.onclick = () => { const p = locate(durations, m.ms); if (p) play(p.n - 1, p.offsetMs, true); };
    t.oninput = () => { m.label = t.value; };
    li.append(go, t); ul.append(li);
  }
  const summary = el("textarea"); summary.rows = 3; summary.maxLength = 1500; summary.placeholder = "Short summary (English and/or Paite)"; summary.value = it.summary || "";
  const parts = it.segments.map((s) => { const t = el("textarea"); t.rows = 2; t.placeholder = "Transcript, part " + s.n + " (optional)"; t.value = (it.transcript.find((p) => p.n === s.n) || {}).text || ""; return t; });
  const note = el("input"); note.maxLength = 300; note.placeholder = "Note (optional)";
  const row = el("div", "row3"), save = el("button", "", "Save edits"), ok = el("button", "primary", "Accept"), no = el("button", "", "Reject");
  save.type = ok.type = no.type = "button";
  const edit = () => post("/review/api/oral/edit", { id: it.id, summary: summary.value, marks, transcript: it.segments.map((s, i) => ({ n: s.n, text: parts[i].value })) });
  save.onclick = async () => { $("status").textContent = (await edit()).ok ? "Saved." : "Could not save."; };
  async function decide(decision) {
    ok.disabled = no.disabled = true;
    try {
      if (decision === "accept" && !(await edit()).ok) throw new Error();
      const r = await post("/review/api/oral/decide", { id: it.id, decision, note: note.value });
      if (r.status === 409) { $("status").textContent = "This is your own recording. Another reviewer will check it."; ok.disabled = no.disabled = false; return; }
      if (!r.ok) throw new Error();
      last = it.id; $("undo").hidden = false; $("status").textContent = decision === "accept" ? "Accepted." : "Rejected."; c.remove();
    } catch { ok.disabled = no.disabled = false; $("status").textContent = "Could not save. Try again."; }
  }
  ok.onclick = () => decide("accept"); no.onclick = () => decide("reject");
  row.append(save, ok, no);
  c.append(el("h2", "", "Time marks"), ul, summary, ...parts, note, row);
  return c;
}
$("undo").onclick = async () => {
  if (!last) return;
  const r = await post("/review/api/oral/undo", { id: last });
  $("status").textContent = r.ok ? "Undone. The recording is back in the queue." : "Nothing to undo.";
  last = null; $("undo").hidden = true; load();
};
load();
