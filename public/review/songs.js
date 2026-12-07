// Reviewer page for La Lehkhiak (src/songs.ts): add a song, check each English line, publish or withdraw.
// DOM building with textContent only.
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const statusLine = $("status");
  const el = (tag, props, ...kids) => {
    const n = document.createElement(tag);
    if (props) for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === "text") n.textContent = v; else if (k === "class") n.className = v;
      else if (k === "on") for (const [ev, fn] of Object.entries(v)) n.addEventListener(ev, fn);
      else n.setAttribute(k, v === true ? "" : v);
    }
    for (const k of kids.flat()) if (k) n.append(k);
    return n;
  };
  const say = (t) => { statusLine.textContent = t || ""; };
  async function call(path, body) {
    const init = body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
    let r;
    try { r = await fetch("/review/api/songs" + path, init); } catch { return { ok: false, data: { message: "No connection. Please try again." } }; }
    if (r.status === 401) { location.replace("/review/login"); return { ok: false, data: {} }; }
    let data = {}; try { data = await r.json(); } catch { /* not JSON */ }
    return { ok: r.ok, data };
  }
  const problem = (r) => r.data.message || r.data.error || "Something went wrong.";

  async function loadList() {
    const r = await call("");
    const box = $("songs");
    if (!r.ok) return box.replaceChildren(el("p", { class: "msg", text: problem(r) }));
    const songs = r.data.songs || [];
    box.replaceChildren(...(songs.length ? songs.map((s) => el("div", { class: "item" },
      el("button", { type: "button", class: "title", text: s.title, on: { click: () => openSong(s.id) } }),
      el("p", { class: "meta", text: `${s.status} · ${s.lines} lines: ${s.open} open, ${s.translated} to check, ${s.approved} approved${s.open_data ? " · open data" : ""}${s.pending ? ` · ${s.pending} suggestions waiting` : ""}` }))) : [el("p", { class: "empty", text: "No songs yet." })]));
  }

  async function openSong(id) {
    const r = await call("/" + id);
    const box = $("song");
    if (!r.ok) return say(problem(r));
    const { song, lines } = r.data;
    const msg = el("p", { class: "msg" });
    const refresh = () => { loadList(); openSong(id); };
    const parts = [];
    let part = null;
    for (const l of lines) {
      if (l.part !== part) { part = l.part; parts.push(el("h3", { class: "sg-part", text: part })); }
      const pa = el("input", { maxlength: 300, "aria-label": "Paite line" }); pa.value = l.paite;
      const en = el("textarea", { rows: 2, maxlength: 300, "aria-label": "English line" }); en.value = l.english || "";
      const note = el("input", { maxlength: 300, placeholder: "Note to the translator (when sending back)", "aria-label": "Note" });
      const out = el("p", { class: "meta", text: `${l.status}${l.translator ? " · " + l.translator : ""}${l.review_note ? " · note: " + l.review_note : ""}` });
      const act = (decision) => async () => {
        const res = await call(`/${id}/line`, { n: l.n, decision, english: en.value.trim() || undefined, paite: pa.value.trim() !== l.paite ? pa.value.trim() : undefined, note: note.value.trim() || undefined });
        if (!res.ok) out.textContent = problem(res); else refresh();
      };
      const sugs = (l.suggestions || []).map((q) => {
        const text = el("textarea", { rows: 2, maxlength: 300, "aria-label": "Suggested English" }); text.value = q.english;
        const res = el("p", { class: "meta", text: `${q.name || "No name"} · ${new Date(q.at).toLocaleDateString()}` });
        const use = async () => { const r = await call(`/${id}/line`, { n: l.n, decision: "approve", use: q.id, english: text.value.trim() !== q.english ? text.value.trim() : undefined, paite: pa.value.trim() !== l.paite ? pa.value.trim() : undefined }); if (!r.ok) res.textContent = problem(r); else refresh(); };
        const no = async () => { const r = await call(`/${id}/suggestion`, { id: q.id, decision: "not_used" }); if (!r.ok) res.textContent = problem(r); else refresh(); };
        return el("div", { class: "item" }, text, res, el("div", { class: "actions" }, el("button", { type: "button", class: "accept", text: "Use this", on: { click: use } }), el("button", { type: "button", text: "Not this one", on: { click: no } })));
      });
      parts.push(el("div", { class: "sg-line" }, pa, en, out, ...sugs, note, el("div", { class: "actions" },
        el("button", { type: "button", class: "accept", text: l.status === "approved" ? "Approve again" : "Approve", on: { click: act("approve") } }),
        el("button", { type: "button", text: "Send back", on: { click: act("return") } }))));
    }
    const publish = el("button", { type: "button", class: "go", text: "Publish", on: { click: async () => { const res = await call(`/${id}/publish`, {}); if (!res.ok) msg.textContent = problem(res); else refresh(); } } });
    const withdraw = el("button", { type: "button", class: "danger", text: "Withdraw", on: { click: async () => { if (!confirm("Take this song down?")) return; const res = await call(`/${id}/withdraw`, {}); if (!res.ok) msg.textContent = problem(res); else refresh(); } } });
    box.replaceChildren(el("h3", { text: `${song.title} (${song.status})` }), msg, ...parts,
      el("div", { class: "actions" }, song.status === "translating" ? publish : null, song.status !== "withdrawn" ? withdraw : null));
    box.scrollIntoView({ block: "start" });
  }

  const field = (k) => $("f-" + k).value;
  const lyrics = () => field("lyrics");
  $("preview").addEventListener("click", async () => {
    const r = await call("/preview", { lyrics: lyrics() });
    const box = $("parsed");
    if (!r.ok) return box.replaceChildren(el("p", { class: "msg", text: problem(r) }));
    const parts = r.data.parts || [];
    box.replaceChildren(el("p", { class: "meta", text: `${parts.length} parts, ${parts.reduce((n, p) => n + p.lines.length, 0)} lines` }),
      ...parts.map((p) => el("div", null, el("h3", { class: "sg-part", text: p.part }), ...p.lines.map((t) => el("p", { class: "txt", lang: "pck", text: t })))));
  });
  $("add").addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = { lyrics: lyrics(), open_data: $("f-open_data").checked };
    for (const k of ["title", "title_en", "singer", "lyricist", "composer", "year", "source", "link", "rights_holder", "rights_evidence"]) body[k] = field(k);
    const r = await call("", body);
    if (!r.ok) return say(problem(r));
    say(`Saved: ${r.data.lines} lines. Writers can translate it now.`);
    $("add").reset(); $("parsed").replaceChildren();
    loadList();
  });
  loadList();
})();
