// Reviewer page for Laikung Pa'n: the approval queue, comment moderation and blocking writers.
// DOM building with textContent only. The one innerHTML use is Marks.renderMarks output (it escapes first).
(() => {
  "use strict";
  const me = document.currentScript;
  const API = me.dataset.api;
  const $ = (id) => document.getElementById(id);
  const statusLine = $("status");

  const el = (tag, props, ...kids) => {
    const n = document.createElement(tag);
    if (props) for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === "text") n.textContent = v;
      else if (k === "class") n.className = v;
      else if (k === "on") for (const [ev, fn] of Object.entries(v)) n.addEventListener(ev, fn);
      else n.setAttribute(k, v === true ? "" : v);
    }
    for (const k of kids.flat()) if (k) n.append(k);
    return n;
  };
  const clear = (n) => { while (n.firstChild) n.removeChild(n.firstChild); };
  const when = (ms) => (ms ? new Date(ms).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
  const whenFull = (ms) => new Date(ms).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const KIND = { article: "Article", poem: "Poem", story: "Story", note: "Note" };
  const LANG = { pck: "Paite", en: "English", mixed: "Both" };

  async function call(path, body) {
    const init = body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
    let r;
    try { r = await fetch(API + path, init); } catch { return { ok: false, status: 0, data: {} }; }
    if (r.status === 401) { location.replace(me.dataset.login); return { ok: false, status: 401, data: {} }; }
    if (r.status === 403) statusLine.textContent = "You are not signed in as a reviewer.";
    let data = {};
    try { data = await r.json(); } catch { /* not JSON */ }
    return { ok: r.ok, status: r.status, data };
  }
  const problem = (r) => r.data.message || r.data.error || "Something went wrong.";
  const note = (parent, text, ok) => {
    const old = parent.querySelector(":scope > .msg");
    if (old) old.remove();
    parent.append(el("p", { class: ok ? "msg ok" : "msg", text }));
  };
  const list = (d, key) => (Array.isArray(d) ? d : d[key] || []);

  // ---- Queue
  async function loadQueue() {
    const box = $("queue");
    clear(box);
    const r = await call("/queue");
    if (!r.ok) return note(box, problem(r));
    const rows = list(r.data, "queue");
    if (!rows.length) box.append(el("p", { class: "empty", text: "Nothing is waiting." }));
    for (const it of rows) box.append(queueItem(it));
  }
  function queueItem(it) {
    const isEdit = it.kind === "edit" || it.type === "edit" || it.change === "edit" || it.hasPendingEdit === true;
    const text = el("div", { class: "txt" });
    // Marks.renderMarks escapes all text first, so assigning its output to innerHTML is safe.
    text.innerHTML = window.Marks.renderMarks(it.body || "", { block: true });
    const reason = el("textarea", { "data-editor": "plain", rows: 2, maxlength: 500, placeholder: "Note to the writer (needed to reject)", "aria-label": "Note to the writer" });
    const wid = it.writer && it.writer.id !== undefined ? it.writer.id : it.writerId;
    const w = it.writer || {};
    const card = el("div", { class: "block" },
      el("div", null, el("span", { class: "tag", text: isEdit ? "Edit" : "New" }), el("span", { class: "tag", text: KIND[it.kind] || KIND[it.pieceKind] || "" }), el("span", { class: "tag", text: LANG[it.lang] || "" }), it.event ? el("span", { class: "tag", text: it.event }) : null),
      el("h3", { text: it.title || "Untitled" }),
      el("p", { class: "meta", text: `${w.name || ""} · ${w.email || ""} · ${when(it.submittedAt)}` }),
      text, reason);
    const decide = async (decision) => {
      if (decision === "reject" && !reason.value.trim()) return note(card, "Add a note for the writer first.");
      for (const b of card.querySelectorAll("button")) b.disabled = true;
      const r = await call("/decide", { id: it.id, decision, note: reason.value.trim() || undefined });
      if (!r.ok) { for (const b of card.querySelectorAll("button")) b.disabled = false; return note(card, problem(r)); }
      card.replaceChildren(el("p", { class: "msg ok", text: decision === "approve" ? "Published." : "Returned to the writer." }));
    };
    card.append(historyPanel(it.id));
    card.append(el("div", { class: "actions" },
      el("button", { type: "button", class: "accept", text: "Approve", on: { click: () => decide("approve") } }),
      el("button", { type: "button", class: "danger", text: "Reject", on: { click: () => decide("reject") } }),
      wid !== undefined ? pictureButton(wid, card) : null,
      wid !== undefined ? blockButton(wid, card) : null));
    return card;
  }
  function pictureButton(writerId, card) {
    return el("button", { type: "button", class: "danger", text: "Remove Picture", on: { click: async () => {
      if (!confirm("Remove this writer's profile picture?")) return;
      const r = await call("/avatar/delete", { writerId });
      note(card, r.ok ? "Picture removed." : problem(r), r.ok);
    } } });
  }
  function blockButton(writerId, card) {
    return el("button", { type: "button", class: "danger", text: "Block Writer", on: { click: async () => {
      if (!confirm("Block this writer? They will not be able to sign in or submit.")) return;
      const r = await call("/block", { writerId, blocked: true });
      note(card, r.ok ? "Writer blocked." : problem(r), r.ok);
    } } });
  }

  // ---- History: every reviewer action on a piece, with Restore for edits
  function historyPanel(id, onRestored) {
    const box = el("div", { class: "hist" }, el("h4", { text: "History" }));
    const rows = el("div");
    box.append(rows);
    async function load() {
      clear(rows);
      const r = await call("/log?id=" + encodeURIComponent(id));
      if (!r.ok) return note(rows, problem(r));
      const log = list(r.data, "log");
      if (!log.length) rows.append(el("p", { class: "empty", text: "Nothing yet." }));
      for (const l of log) {
        rows.append(el("div", { class: "item" },
          el("p", { class: "meta", text: `${whenFull(l.createdAt)} \u00b7 ${l.reviewer}` }),
          el("p", { text: l.summary }),
          l.canRestore ? el("div", { class: "actions" }, el("button", { type: "button", text: "Restore This Version", on: { click: async () => {
            if (!confirm("Put this earlier version back? This updates the public page now.")) return;
            const d = await call("/restore", { logId: l.id });
            if (!d.ok) return note(box, problem(d));
            if (onRestored) onRestored(); else load();
          } } })) : null));
      }
    }
    load();
    return box;
  }

  // ---- Published: search, open, edit
  let pubQuery = "";
  async function loadPublished() {
    const box = $("published");
    clear(box);
    const r = await call("/published?q=" + encodeURIComponent(pubQuery));
    if (!r.ok) return note(box, problem(r));
    const rows = list(r.data, "pieces");
    if (!rows.length) box.append(el("p", { class: "empty", text: "No published pieces found." }));
    for (const p of rows) {
      box.append(el("div", { class: "item" },
        el("p", { class: "meta", text: `${KIND[p.kind] || p.kind} \u00b7 ${p.writer.name} \u00b7 ${when(p.publishedAt)}${p.updatedAt > p.publishedAt ? " \u00b7 edited " + when(p.updatedAt) : ""}` }),
        el("h3", { text: p.title }),
        el("div", { class: "actions" }, el("button", { type: "button", text: "Open", on: { click: () => openEditor(p.id) } }), el("a", { href: "/writings/" + p.slug, text: "View Page" }))));
    }
  }
  async function openEditor(id) {
    const host = $("pubeditor");
    clear(host);
    const r = await call("/piece?id=" + encodeURIComponent(id));
    if (!r.ok) return note(host, problem(r));
    const p = r.data.piece;
    const title = el("input", { maxlength: 160, "aria-label": "Title", "data-editor": "off" }); title.value = p.title;
    const kind = el("select", { "aria-label": "Kind" }, Object.keys(KIND).map((k) => el("option", { value: k, text: KIND[k] }))); kind.value = p.kind;
    const lang = el("select", { "aria-label": "Language" }, Object.keys(LANG).map((k) => el("option", { value: k, text: LANG[k] }))); lang.value = p.lang;
    const body = el("textarea", { rows: 14, maxlength: 100000, "aria-label": "Text", "data-editor": "desk", "data-upload": "/review/api/img" }); body.value = p.body;
    const why = el("input", { maxlength: 300, "aria-label": "What did you change?", placeholder: "What did you change? (optional)", "data-editor": "off" });
    const card = el("div", { class: "block" },
      el("h3", { text: `Edit: ${p.writer.name}` }),
      el("label", null, "Title ", title), el("label", null, "Kind ", kind), el("label", null, "Language ", lang), el("label", null, "Text ", body),
      el("label", null, "What did you change? (optional) ", why),
      el("div", { class: "actions" },
        el("button", { type: "button", class: "accept", text: "Save Changes", on: { click: async (e) => {
          if (!confirm("This updates the public page now.")) return;
          e.target.disabled = true;
          const d = await call("/edit", { id: p.id, title: title.value, body: body.value, kind: kind.value, lang: lang.value, note: why.value.trim() || undefined });
          e.target.disabled = false;
          if (!d.ok) return note(card, d.data.error === "bad_request" ? "Nothing changed, or something is missing." : problem(d));
          loadPublished(); openEditor(p.id);
        } } }),
        el("button", { type: "button", text: "Close", on: { click: () => clear(host) } })));
    card.append(historyPanel(p.id, () => { loadPublished(); openEditor(p.id); }));
    host.append(card);
    card.scrollIntoView({ block: "nearest" });
  }
  $("pubsearch").addEventListener("submit", (e) => { e.preventDefault(); pubQuery = $("pubq").value.trim(); loadPublished(); });

  // ---- Comments
  async function loadComments() {
    const box = $("comments");
    clear(box);
    const r = await call("/comments?limit=100");
    if (!r.ok) return note(box, problem(r));
    const rows = list(r.data, "comments");
    if (!rows.length) box.append(el("p", { class: "empty", text: "No comments yet." }));
    for (const m of rows) {
      const body = el("p", { class: "pre" });
      // Marks.renderMarks (inline mode) escapes first, so this innerHTML is safe.
      body.innerHTML = window.Marks.renderMarks(m.body || "");
      const piece = m.slug ? el("a", { href: "/writings/" + m.slug, text: m.title || m.pieceTitle || m.slug }) : (m.title || m.pieceTitle || "");
      const row = el("div", { class: "item" },
        el("p", { class: "meta" }, `${m.name} · `, el("strong", { text: m.email || m.phone || "" }), ` · ${when(m.createdAt)} · on `, piece, m.reports ? el("strong", { text: ` · Reported ${m.reports} ${m.reports === 1 ? "time" : "times"}` }) : null),
        body,
        el("div", { class: "actions" },
          el("button", { type: "button", class: "danger", text: "Delete", on: { click: async () => {
            if (!confirm("Delete this comment?")) return;
            const d = await call("/comment/delete", { id: m.id });
            if (d.ok) row.remove(); else note(row, problem(d));
          } } }),
          m.writerId != null ? pictureButton(m.writerId, row) : null,
          m.writerId != null ? blockButton(m.writerId, row) : null));
      box.append(row);
    }
  }

  loadQueue();
  loadPublished();
  loadComments();
})();
