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
      el("div", null, el("span", { class: "tag", text: isEdit ? "Edit" : "New" }), el("span", { class: "tag", text: KIND[it.kind] || KIND[it.pieceKind] || "" }), el("span", { class: "tag", text: LANG[it.lang] || "" })),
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
        el("p", { class: "meta" }, `${m.name} · `, el("strong", { text: m.phone || "" }), ` · ${when(m.createdAt)} · on `, piece),
        body,
        el("div", { class: "actions" },
          el("button", { type: "button", class: "danger", text: "Delete", on: { click: async () => {
            if (!confirm("Delete this comment?")) return;
            const d = await call("/comment/delete", { id: m.id });
            if (d.ok) row.remove(); else note(row, problem(d));
          } } }),
          m.writerId !== undefined ? pictureButton(m.writerId, row) : null,
          m.writerId !== undefined ? blockButton(m.writerId, row) : null));
      box.append(row);
    }
  }

  loadQueue();
  loadComments();
})();
