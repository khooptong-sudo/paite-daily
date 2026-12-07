// Translate Songs (src/songs.ts): pick a song, then write English beside each Paite line. Partial work saves.
// DOM building with textContent only.
(() => {
  "use strict";
  const app = document.getElementById("app"), statusLine = document.getElementById("status");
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
  const say = (t, err) => { statusLine.textContent = t || ""; statusLine.className = err ? "status err" : "status"; };
  async function api(path, body) {
    const init = body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
    try {
      const r = await fetch("/write/api/songs" + path, init);
      let data = {}; try { data = await r.json(); } catch { /* not JSON */ }
      return { ok: r.ok, status: r.status, data };
    } catch { return { ok: false, status: 0, data: { message: "No connection. Please try again." } }; }
  }
  const signIn = () => app.replaceChildren(el("p", null, "Please ", el("a", { href: "/write/", text: "sign in as a writer" }), " first, then come back here."));

  async function list() {
    say("");
    const r = await api("");
    if (r.status === 401) return signIn();
    if (!r.ok) return app.replaceChildren(el("p", { class: "muted", text: r.data.message || "Something went wrong." }));
    const songs = r.data.songs || [];
    app.replaceChildren(el("p", { class: "muted", text: "Pick a song and write what each Paite line means in English. Your English goes to the reviewers. You can save any time and come back." }),
      songs.length ? el("ul", { class: "list" }, songs.map((s) => el("li", { class: "item" },
        el("h3", { text: s.title }),
        el("p", { class: "meta", text: [s.title_en, s.singer].filter(Boolean).join(" · ") }),
        el("p", { class: "meta", text: `${s.approved + s.translated} of ${s.lines} lines written, ${s.approved} checked` }),
        el("button", { type: "button", text: "Translate", on: { click: () => open(s.id) } })))) : el("p", { class: "muted", text: "No songs are waiting for translation right now. Please check back soon." }));
  }

  async function open(id) {
    const r = await api("/" + id);
    if (r.status === 401) return signIn();
    if (!r.ok) return say(r.data.message || "Something went wrong.", true);
    const { song, lines, agreed, terms } = r.data;
    const boxes = new Map();
    const progress = el("p", { class: "meta" });
    const done = () => { const n = lines.filter((l) => l.status === "approved" || (boxes.get(l.n) ? boxes.get(l.n).value.trim() : l.english)).length; progress.textContent = `${n} of ${lines.length} lines written`; };
    const rows = [];
    let part = null;
    for (const l of lines) {
      if (l.part !== part) { part = l.part; rows.push(el("h3", { class: "sg-part", text: part })); }
      let right;
      if (l.status === "approved") right = el("p", { class: "meta", text: l.english + "  (checked)" });
      else {
        const t = el("textarea", { maxlength: 300, rows: 2, "aria-label": "English for: " + l.paite, "data-editor": "plain", on: { input: done } });
        t.value = l.english || "";
        boxes.set(l.n, t);
        right = el("div", null, t, l.review_note ? el("p", { class: "note", text: "Reviewer: " + l.review_note }) : null,
          l.translator && l.status === "translated" ? el("p", { class: "meta", text: "By " + l.translator }) : null);
      }
      rows.push(el("div", { class: "sg-row" }, el("p", { class: "p", lang: "pck", text: l.paite }), right));
    }
    const agree = el("input", { type: "checkbox", id: "agree" });
    const save = el("button", { type: "button", class: "btn", text: "Save" });
    save.addEventListener("click", async () => {
      const changed = [...boxes].filter(([n, t]) => { const l = lines.find((x) => x.n === n); return t.value.trim() && t.value.trim() !== (l.english || ""); }).map(([n, t]) => ({ n, english: t.value.trim() }));
      if (!changed.length) return say("Nothing new to save.");
      if (!agreed && !agree.checked) return say("Please tick the box to agree first.", true);
      save.disabled = true;
      const res = await api(`/${id}/lines`, { lines: changed, agree: agreed || agree.checked });
      save.disabled = false;
      if (!res.ok) return say(res.data.message || "Something went wrong.", true);
      say(res.data.skipped ? `Saved. ${res.data.skipped} lines were already checked and were left as they are.` : "Saved. Thank you!");
      open(id);
    });
    app.replaceChildren(
      el("button", { type: "button", class: "sg-back", text: "← All songs", on: { click: list } }),
      el("h2", { text: song.title }), song.title_en ? el("p", { class: "meta", text: song.title_en }) : null, progress,
      ...rows,
      agreed ? null : el("label", { class: "check", for: "agree" }, agree, el("span", { text: terms })),
      el("div", { class: "actions" }, save));
    done();
  }
  list();
})();
