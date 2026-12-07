(() => {
  const me = document.currentScript;
  const API = me.dataset.api;
  const LOGIN = me.dataset.login;
  const ADMIN = me.dataset.admin === "1";
  const $ = (id) => document.getElementById(id);
  const statusLine = $("status");

  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    if (props) for (const [k, v] of Object.entries(props)) {
      if (k === "text") n.textContent = v;
      else if (k === "class") n.className = v;
      else if (k === "on") for (const [ev, fn] of Object.entries(v)) n.addEventListener(ev, fn);
      else if (v !== undefined && v !== null) n.setAttribute(k, v);
    }
    for (const k of kids) if (k) n.append(k);
    return n;
  }
  const date = (ms) => new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  const clear = (n) => { while (n.firstChild) n.removeChild(n.firstChild); };

  // Returns { ok, status, data }. 401 leaves the page; 403 says so in the status line.
  async function call(path, body) {
    const init = { headers: {} };
    if (body !== undefined) {
      init.method = "POST";
      init.headers["content-type"] = "application/json";
      if (ADMIN) init.headers["X-Admin"] = "1";
      init.body = JSON.stringify(body);
    }
    let r;
    try { r = await fetch(API + path, init); } catch { return { ok: false, status: 0, data: {} }; }
    if (r.status === 401) { location.replace(LOGIN); return { ok: false, status: 401, data: {} }; }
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

  // ---- 0. Written by AI: answers waiting for a reviewer's check
  const secAi = $("sec-ai");
  const aiPick = el("select", { "aria-label": "Show" }, el("option", { value: "waiting", text: "Waiting" }), el("option", { value: "checked", text: "Checked" }));
  const aiCount = el("p", { class: "meta", role: "status" });
  const aiList = el("div");
  secAi.append(el("div", { class: "row" }, aiPick), aiCount, aiList);
  aiPick.addEventListener("change", loadAi);
  if (window.Segmented) window.Segmented.enhance(aiPick);
  async function loadAi() {
    clear(aiList);
    const r = await call("/ai-written");
    if (!r.ok) { note(aiList, problem(r)); return; }
    aiCount.textContent = r.data.waiting + (r.data.waiting === 1 ? " answer waiting for your check" : " answers waiting for your check");
    const items = r.data.items.filter((i) => (aiPick.value === "waiting") === !i.review);
    if (!items.length) { aiList.append(el("p", { class: "empty", text: "Nothing here." })); return; }
    for (const i of items) {
      const row = el("div", { class: "item" }, el("p", null, el("strong", { text: i.question })), el("p", { text: i.answer }));
      row.append(el("p", { class: "meta", text: i.sources.length ? "Sources: " + i.sources.map((s) => s.title).join("; ") : "No sources" }));
      if (i.review) row.append(el("p", { class: "meta", text: (i.review.status === "approved" ? "Approved by " : "Rejected by ") + i.review.by + " on " + String(i.review.at).slice(0, 10) }));
      else {
        const decide = async (status) => {
          const d = await call("/ai-written/review", { kind: i.kind, ref: i.ref, status });
          if (d.ok) loadAi(); else note(row, problem(d));
        };
        row.append(el("div", { class: "row" },
          el("button", { class: "go", type: "button", text: "Approve", on: { click: () => decide("approved") } }),
          el("button", { type: "button", text: "Reject", on: { click: () => decide("rejected") } })));
      }
      aiList.append(row);
    }
  }

  // ---- 1. Sources
  // A source's kind as a reviewer reads it. "Published article" keeps a reference article apart from the wiki's own Articles card.
  const KIND_TEXT = { book: "Book", article: "Published article", web: "Web page", other: "Other" };
  const secSources = $("sec-sources");
  const picker = el("select", { "aria-label": "Status" });
  for (const [s, label] of [["pending", "Pending"], ["approved", "Approved"], ["rejected", "Rejected"], ["withdrawn", "Withdrawn"]]) picker.append(el("option", { value: s, text: label }));
  const list = el("div");
  secSources.append(el("div", { class: "row" }, picker), list);
  picker.addEventListener("change", loadSources);
  if (window.Segmented) window.Segmented.enhance(picker); // a clickable panel instead of the dropdown

  let sourcesCall = 0;
  async function loadSources() {
    clear(list);
    const status = picker.value;
    const mine = ++sourcesCall;
    const r = await call("/sources?status=" + encodeURIComponent(status));
    if (mine !== sourcesCall) return; // a newer request has taken over
    if (!r.ok) { note(list, problem(r)); return; }
    if (!r.data.sources.length) { list.append(el("p", { class: "empty", text: "Nothing here." })); return; }
    for (const s of r.data.sources) list.append(sourceRow(s, status));
  }

  function sourceRow(s, status) {
    const detail = el("div");
    const meta = [KIND_TEXT[s.kind] || s.kind, s.rights, s.author, s.year, s.chunks + " passages", "added by " + s.added_by, date(s.created_at)].filter((x) => x !== null && x !== undefined && x !== "");
    const title = el("button", { class: "title", type: "button", text: s.title, "aria-expanded": "false" });
    const row = el("div", { class: "item" }, title, el("p", { class: "meta", text: meta.join(" · ") }), detail);
    title.addEventListener("click", async () => {
      if (detail.firstChild) { clear(detail); title.setAttribute("aria-expanded", "false"); return; }
      title.setAttribute("aria-expanded", "true");
      const r = await call("/source?id=" + s.id);
      if (!r.ok) { note(detail, problem(r)); return; }
      showDetail(detail, r.data.source, status);
    });
    return row;
  }

  function showDetail(box, s, status) {
    clear(box);
    // Publishing on Laikung Pa'n comes first, above the passages, so it is easy to find.
    if (status === "approved" && !ADMIN) box.append(publishPanel(s));
    if (s.rights_note) box.append(el("p", { text: s.rights_note }));
    if (s.url) {
      box.append(s.url.startsWith("https://")
        ? el("p", null, el("a", { href: s.url, target: "_blank", rel: "noopener", text: s.url }))
        : el("p", { class: "meta", text: s.url }));
    }
    for (const c of (s.chunks || [])) {
      box.append(el("div", { class: "block" }, el("p", { class: "meta", text: c.locator || "#" + c.ordinal }), marked(el("div", { class: "pre md" }), c.text, true)));
    }
    const actions = el("div", { class: "row" });
    const done = async (r) => {
      if (r.ok) { await loadSources(); return; }
      if (r.data.error === "no_text") note(box, "This source has no passages yet.");
      else note(box, problem(r));
    };
    if (status === "pending") {
      actions.append(
        el("button", { class: "go", type: "button", text: "Approve", on: { click: async () => done(await call("/decide", { id: s.id, decision: "approve" })) } }),
        el("button", { type: "button", text: "Reject", on: { click: async () => done(await call("/decide", { id: s.id, decision: "reject" })) } }),
      );
    }
    if (status === "pending" || status === "approved") {
      const form = el("div");
      actions.append(el("button", { class: "danger", type: "button", text: "Withdraw", on: { click: () => {
        if (form.firstChild) return;
        const reason = el("textarea", { "aria-label": "Reason", placeholder: "Reason (optional)" });
        form.append(reason, el("div", { class: "row" }, el("button", { class: "danger", type: "button", text: "Confirm withdraw", on: { click: async () => done(await call("/withdraw", { id: s.id, reason: reason.value.trim() || undefined })) } })));
      } } }));
      box.append(actions, form);
    } else box.append(actions);
  }

  // ---- Publish an approved source on Laikung Pa'n, under its author's name (the owner only). ----
  const WAPI = API.replace(/\/wiki$/, "/writings");
  async function wcall(path, body) {
    const init = body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
    let r;
    try { r = await fetch(WAPI + path, init); } catch { return { ok: false, status: 0, data: {} }; }
    let data = {};
    try { data = await r.json(); } catch { /* not JSON */ }
    return { ok: r.ok, status: r.status, data };
  }
  const lab = (label, input) => el("label", { class: "pubsrc-f" }, el("span", { text: label }), input);
  function publishPanel(s) {
    const wrap = el("section", { class: "block pubsrc" });
    const open = el("button", { type: "button", class: "go", text: "Publish on Laikung Pa'n" });
    wrap.append(el("h3", { text: "Laikung Pa'n" }), el("p", { class: "meta", text: "Put this article on Laikung Pa'n under its author's name. It stays shared with permission (all rights with the author) and stays linked to this source." }), open);
    open.addEventListener("click", async () => {
      open.disabled = true;
      const [src, au] = await Promise.all([wcall(`/from-source?id=${s.id}`), wcall("/authors")]);
      open.remove();
      if (!src.ok) { wrap.append(el("p", { class: "meta", text: src.data.error === "not_approved" ? "Only an approved source can be published." : problem(src) })); return; }
      if (src.data.published) { wrap.append(el("p", null, "Already on Laikung Pa'n: ", el("a", { href: `/writings/${src.data.published}`, target: "_blank", rel: "noopener", text: `/writings/${src.data.published}` }))); return; }
      if (!src.data.owner) { wrap.append(el("p", { class: "meta", text: "Only the site owner can publish a source on Laikung Pa'n." })); return; }
      const authors = (au.data && au.data.authors) || [];
      const guess = (s.author || "").toLowerCase().replace(/^(pu|pi)\s+/, "");
      const who = el("select", { "aria-label": "Author" },
        el("option", { value: "new", text: "New author…" }),
        ...authors.map((a) => el("option", { value: String(a.id), text: `${a.honorific ? a.honorific + " " : ""}${a.name}${a.profile ? " (author profile)" : " (writer account)"} · ${a.pieces} ${a.pieces === 1 ? "piece" : "pieces"}` })));
      const match = authors.find((a) => guess && a.name.toLowerCase() === guess);
      if (match) who.value = String(match.id);
      const name = el("input", { maxlength: "60", placeholder: "Author's name, as it should appear", "aria-label": "Author's name" });
      name.value = (s.author || "").replace(/^(Pu|Pi)\s+/i, "");
      const hon = el("select", { "aria-label": "Honorific" }, el("option", { value: "", text: "No honorific" }), el("option", { value: "Pu", text: "Pu" }), el("option", { value: "Pi", text: "Pi" }));
      if (/^Pu\s/i.test(s.author || "")) hon.value = "Pu"; else if (/^Pi\s/i.test(s.author || "")) hon.value = "Pi";
      const newRow = el("div", { class: "row" }, name, hon);
      const sync = () => { newRow.hidden = who.value !== "new"; };
      who.addEventListener("change", sync); sync();
      const title = el("input", { maxlength: "160", "aria-label": "Title" });
      title.value = src.data.source.title || "";
      const kind = el("select", { "aria-label": "Kind" }, ...[["article", "Laigelh · Article"], ["poem", "Lavui · Poem"], ["story", "Story"], ["note", "Note"]].map(([v, t]) => el("option", { value: v, text: t })));
      const lang = el("select", { "aria-label": "Language" }, ...[["pck", "Paite"], ["en", "English"], ["mixed", "Paite and English"]].map(([v, t]) => el("option", { value: v, text: t })));
      lang.value = src.data.source.language || "pck";
      const body = el("textarea", { rows: "16", maxlength: "100000", "data-editor": "desk", "data-upload": "/review/api/img", "aria-label": "Text" });
      body.value = src.data.body || "";
      const how = el("input", { maxlength: "500", placeholder: "For example: WhatsApp from the author, 3 Dec 2026", "aria-label": "How did the author agree?" });
      const msg = el("p", { class: "meta", role: "status" });
      const go = el("button", { type: "button", class: "go", text: "Publish now" });
      go.addEventListener("click", async () => {
        if (!title.value.trim() || !body.value.trim()) { msg.textContent = "A title and the text are needed."; return; }
        if (who.value === "new" && name.value.trim().length < 2) { msg.textContent = "Write the author's name."; return; }
        if (!how.value.trim()) { msg.textContent = "How did the author agree? Write it in the box."; return; }
        if (!confirm(`Publish "${title.value.trim()}" on Laikung Pa'n now? Readers will see it straight away.`)) return;
        go.disabled = true; msg.textContent = "Publishing…";
        const r = await wcall("/from-source", { sourceId: s.id, title: title.value.trim(), body: body.value, kind: kind.value, lang: lang.value, evidence: how.value.trim(), ...(who.value === "new" ? { authorName: name.value.trim(), honorific: hon.value || null } : { writerId: Number(who.value) }) });
        if (r.ok) { clear(wrap); wrap.append(el("h3", { text: "Published on Laikung Pa'n" }), el("p", null, el("a", { href: `/writings/${r.data.slug}`, target: "_blank", rel: "noopener", text: `Open /writings/${r.data.slug}` }))); return; }
        go.disabled = false;
        msg.textContent = r.data.error === "already_published" ? "This source is already on Laikung Pa'n." : r.data.error === "owner_only" ? "Only the site owner can publish a source." : problem(r);
      });
      wrap.append(
        lab("Author", who), newRow,
        lab("Title", title),
        el("div", { class: "row" }, lab("Kind", kind), lab("Language", lang)),
        el("p", { class: "meta", text: "The text below is joined from the source's passages. Check the line breaks of songs, lists and poems before publishing; use the toolbar to fix them." }),
        lab("Text", body),
        lab("How did the author agree?", how),
        el("div", { class: "row" }, go), msg);
    });
    return wrap;
  }

  // ---- 2. Add a source
  const secAdd = $("sec-add");
  const field = (label, input) => { const id = "f-" + label.replace(/\W+/g, "-").toLowerCase(); input.id = id; return [el("label", { for: id, text: label }), input]; };
  // Each option is [value sent to the server, label shown]. Labels start with a capital, site-wide.
  const pick = (opts) => { const s = el("select"); for (const [value, label] of opts) s.append(el("option", { value, text: label })); return s; };
  const kind = pick(Object.entries(KIND_TEXT));
  const rights = pick([["open", "Open"], ["permission", "Permission"], ["quote-only", "Quote only"], ["index-only", "Index only"]]);
  const RIGHTS_HELP = {
    open: "Open: free to use, quote and share in full.",
    permission: "Permission: we have the owner's permission to use it.",
    "quote-only": "Quote only: answers may quote short passages, but the text is not shared in full.",
    "index-only": "Index only: used to find the work, never quoted; visitors are pointed to it.",
  };
  const rightsHelp = el("p", { class: "help", text: RIGHTS_HELP.open });
  rights.addEventListener("change", () => { rightsHelp.textContent = RIGHTS_HELP[rights.value]; syncNote(); });
  // A book as a PDF goes through "Add a Book (PDF)" (books-upload.js), which keeps the pages for reading.
  const bookHint = el("p", { class: "help", hidden: true }, "Adding a book as a PDF? Use ", el("a", { href: "#bookup-h", text: "Add a Book (PDF)" }), " below instead: it keeps the real pages for reading and takes the text from the file.");
  kind.addEventListener("change", () => { bookHint.hidden = kind.value !== "book"; });
  const inputs = { title: el("input", { maxlength: "300" }), author: el("input", { maxlength: "200" }), publisher: el("input", { maxlength: "200" }), year: el("input", { maxlength: "20" }), url: el("input", { type: "url", placeholder: "https://" }), language: pick([["mixed", "Paite and English"], ["en", "English"], ["pck", "Paite"]]), rightsNote: el("input", { maxlength: "1000" }), text: el("textarea", { rows: "8", "data-editor": "desk", "data-upload": ADMIN ? undefined : "/review/api/img", "aria-label": "Source text" }) };
  // Permission means someone else's work: say how the author agreed (kept as the rights note; the server needs it).
  const permHint = el("p", { class: "help", hidden: true, text: "How did the author agree? Write it in the Rights note, for example: WhatsApp from the author, 3 Dec 2026" });
  const syncNote = () => { const p = rights.value === "permission"; permHint.hidden = !p; inputs.rightsNote.maxLength = p ? 500 : 1000; inputs.rightsNote.placeholder = p ? "For example: WhatsApp from the author, 3 Dec 2026" : ""; };
  const addMsg = el("div");
  const addBtn = el("button", { class: "go", type: "button", text: "Add source" });
  const saveBtn = el("button", { type: "button", text: "Save draft" });
  const draftStatus = el("p", { class: "meta", "aria-live": "polite" });
  const draftList = el("div");
  const restoreBox = el("div");
  secAdd.append(
    el("h3", { text: "Your Drafts" }), draftList, restoreBox,
    ...field("Kind", kind), bookHint, ...field("Rights", rights), rightsHelp,
    ...field("Title", inputs.title), ...field("Author", inputs.author), ...field("Publisher", inputs.publisher), ...field("Year", inputs.year),
    ...field("URL", inputs.url), ...field("Language", inputs.language), ...field("Rights note", inputs.rightsNote), permHint, ...field("Text (pasted)", inputs.text),
    el("div", { class: "row" }, addBtn, saveBtn), draftStatus, addMsg,
  );

  // Drafts: saved on the server (private to this reviewer) so work can go on later from any device.
  const FIELD_KEYS = ["kind", "rights", "title", "author", "publisher", "year", "url", "language", "rightsNote", "text"];
  const TYPED_KEYS = ["title", "author", "publisher", "year", "url", "rightsNote", "text"];
  const ctl = { kind, rights, ...inputs };
  const BACKUP = "paite.wikiAddSource";
  let draftId = null, dirty = false, saving = false, again = false, timer = 0;
  const readForm = () => Object.fromEntries(FIELD_KEYS.map((k) => [k, ctl[k].value]));
  const hasContent = () => TYPED_KEYS.some((k) => ctl[k].value.trim());
  function fillForm(f) {
    for (const k of FIELD_KEYS) {
      if (typeof f[k] !== "string") continue;
      ctl[k].value = f[k];
      ctl[k].dispatchEvent(new Event("input", { bubbles: true }));
    }
    bookHint.hidden = kind.value !== "book";
    rightsHelp.textContent = RIGHTS_HELP[rights.value] || ""; syncNote();
  }
  const backup = (saved) => { try { localStorage.setItem(BACKUP, JSON.stringify({ fields: readForm(), id: draftId, at: Date.now(), saved: !!saved })); } catch { /* storage unavailable */ } };
  const unbackup = () => { try { localStorage.removeItem(BACKUP); } catch { /* storage unavailable */ } };
  const timeText = (ms) => new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

  async function saveDraft() {
    clearTimeout(timer);
    if (saving) { again = true; return; }
    saving = true; again = false;
    draftStatus.textContent = "Saving…";
    const sent = JSON.stringify(readForm());
    const r = await call("/source-draft/save", { id: draftId ?? undefined, fields: JSON.parse(sent) });
    saving = false;
    if (!r.ok) {
      draftStatus.textContent = "Not saved: " + (r.data.error === "too_many_drafts" ? "you have 50 drafts; delete some first." : r.status === 0 ? "no connection." : problem(r));
      return;
    }
    draftId = r.data.id;
    if (JSON.stringify(readForm()) === sent) { dirty = false; backup(true); } else dirty = true;
    draftStatus.textContent = "Saved " + timeText(r.data.updatedAt);
    if (again || dirty) schedule();
    loadDrafts();
  }
  function schedule() { clearTimeout(timer); timer = setTimeout(saveDraft, 20000); }
  function changed() {
    dirty = true;
    backup(false);
    if (draftId || hasContent()) schedule();
  }
  for (const c of Object.values(ctl)) { c.addEventListener("input", changed); c.addEventListener("change", changed); }
  saveBtn.addEventListener("click", () => {
    if (!hasContent() && !draftId) { draftStatus.textContent = "Not saved: nothing to save yet."; return; }
    saveDraft();
  });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden" && dirty && (draftId || hasContent())) saveDraft(); });
  addEventListener("beforeunload", (e) => { if (dirty && hasContent()) { e.preventDefault(); e.returnValue = ""; } });

  async function loadDrafts() {
    const r = await call("/source-drafts");
    clear(draftList);
    if (!r.ok) { note(draftList, problem(r)); return; }
    if (!r.data.drafts.length) { draftList.append(el("p", { class: "empty", text: "No drafts." })); return; }
    for (const d of r.data.drafts) {
      const meta = [KIND_TEXT[d.kind] || d.kind, d.chars.toLocaleString() + " characters", "saved " + new Date(d.updatedAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })].filter(Boolean).join(" · ");
      const row = el("div", { class: "item" }, el("p", { class: "title", text: d.title || "Untitled" }), el("p", { class: "meta", text: meta }));
      row.append(el("div", { class: "row" },
        el("button", { type: "button", text: "Open", on: { click: async () => {
          const g = await call("/source-draft?id=" + d.id);
          if (!g.ok) { note(row, problem(g)); return; }
          clearTimeout(timer);
          fillForm(g.data.draft.fields);
          clearTimeout(timer); draftId = g.data.draft.id; dirty = false; clear(restoreBox); clear(addMsg);
          backup(true);
          draftStatus.textContent = "Saved " + timeText(g.data.draft.updatedAt);
          // Show the form it filled: it sits below the list, so without this nothing seems to happen.
          kind.scrollIntoView({ behavior: "smooth", block: "center" });
          inputs.title.focus({ preventScroll: true });
          note(row, `Opened below: "${g.data.draft.fields.title || "Untitled"}".`);
        } } }),
        el("button", { class: "danger", type: "button", text: "Delete", on: { click: async () => {
          if (!confirm("Delete this draft?")) return;
          const x = await call("/source-draft/delete", { id: d.id });
          if (!x.ok && x.data.error !== "not_found") { note(row, problem(x)); return; }
          if (draftId === d.id) { draftId = null; dirty = hasContent(); }
          loadDrafts();
        } } }),
      ));
      draftList.append(row);
    }
  }

  // A backup kept on this device is offered back when its last change never reached the server.
  try {
    const b = JSON.parse(localStorage.getItem(BACKUP) || "null");
    if (b && b.fields && !b.saved && TYPED_KEYS.some((k) => typeof b.fields[k] === "string" && b.fields[k].trim())) {
      restoreBox.append(el("div", { class: "block" },
        el("p", { text: "There is unsaved text from this device (" + new Date(b.at).toLocaleString() + ")." }),
        el("div", { class: "row" },
          el("button", { type: "button", text: "Restore unsaved text from this device", on: { click: () => { fillForm(b.fields); draftId = b.id || null; dirty = true; clear(restoreBox); schedule(); } } }),
          el("button", { type: "button", text: "Discard", on: { click: () => { unbackup(); clear(restoreBox); } } }),
        )));
    }
  } catch { /* unreadable backup */ }
  loadDrafts();

  addBtn.addEventListener("click", async () => {
    if (rights.value === "permission" && !inputs.rightsNote.value.trim()) { clear(addMsg); note(addMsg, "How did the author agree? Write it in the Rights note."); return; }
    const body = { kind: kind.value, rights: rights.value, language: inputs.language.value };
    for (const k of ["title", "author", "publisher", "year", "url", "rightsNote"]) if (inputs[k].value.trim()) body[k] = inputs[k].value.trim();
    if (inputs.text.value.trim()) body.text = inputs.text.value;
    if (draftId) body.draftId = draftId;
    addBtn.disabled = true;
    clearTimeout(timer);
    const r = await call("/source", body);
    addBtn.disabled = false;
    clear(addMsg);
    if (!r.ok) { note(addMsg, r.data.error === "evidence_required" ? "How did the author agree? Write it in the Rights note." : r.data.error === "bad_request" ? "Check the fields: kind, rights and title are needed; the URL must start with http." : problem(r)); if (dirty) schedule(); return; }
    note(addMsg, "Added. Another reviewer must approve it.", true);
    for (const k of TYPED_KEYS) { inputs[k].value = ""; inputs[k].dispatchEvent(new Event("input", { bubbles: true })); }
    clearTimeout(timer); draftId = null; dirty = false; unbackup(); clear(restoreBox); draftStatus.textContent = "";
    loadDrafts();
    picker.value = "pending";
    loadSources();
  });

  // ---- 3. Answers marked wrong
  const secFlagged = $("sec-flagged");
  const flaggedBox = el("div");
  secFlagged.append(flaggedBox);
  const safeHref = (u) => typeof u === "string" && ((u.startsWith("/") && !u.startsWith("//")) || u.startsWith("https://"));
  function renderAnswer(a) {
    const box = el("div", { class: "block" });
    for (const p of a.parts || []) {
      if (p.type === "quote") box.append(el("blockquote", { lang: "pck", text: p.text }));
      else box.append(el("p", { text: p.text }));
    }
    if ((a.sources || []).length) {
      const ol = el("ol");
      for (const s of a.sources) {
        const label = s.title + (s.locator ? " (" + s.locator + ")" : "");
        if (safeHref(s.url)) {
          const ext = s.url.startsWith("https://");
          ol.append(el("li", null, el("a", { href: s.url, target: ext ? "_blank" : null, rel: ext ? "noopener" : null, text: label })));
        } else ol.append(el("li", { text: label }));
      }
      box.append(ol);
    }
    return box;
  }
  async function loadFlagged() {
    clear(flaggedBox);
    const r = await call("/asks/flagged");
    if (!r.ok) { note(flaggedBox, problem(r)); return; }
    if (!r.data.asks.length) { flaggedBox.append(el("p", { class: "empty", text: "No answers marked wrong." })); return; }
    for (const a of r.data.asks) {
      const item = el("div", { class: "item" }, el("p", { class: "title", text: a.q }), el("p", { class: "meta", text: date(a.at) }));
      item.append(a.answer ? renderAnswer(a.answer) : el("p", { class: "empty", text: "The answer was not stored (asked before this page existed)." }));
      for (const v of a.votes) {
        item.append(el("p", { class: "vote" }, el("strong", { text: v.by + ": " }), el("span", { class: v.right ? "yes" : "no", text: v.right ? "Yes" : "No" }), v.note ? el("span", { text: " - " + v.note }) : null));
      }
      flaggedBox.append(item);
    }
  }

  // ---- 4. Questions with no answer
  const secOpen = $("sec-open");
  const openBox = el("div");
  secOpen.append(openBox);
  async function loadOpen() {
    clear(openBox);
    const r = await call("/asks/open");
    if (!r.ok) { note(openBox, problem(r)); return; }
    if (!r.data.questions.length) { openBox.append(el("p", { class: "empty", text: "No open questions." })); return; }
    for (const q of r.data.questions) {
      const item = el("div", { class: "item" });
      const btn = el("button", { type: "button", text: "Dismiss", on: { click: async () => {
        btn.disabled = true;
        const r2 = await call("/asks/dismiss", { qKey: q.qKey });
        if (r2.ok) item.remove(); else { btn.disabled = false; note(item, problem(r2)); }
      } } });
      item.append(
        el("p", { class: "title", text: q.q }),
        el("p", { class: "meta", text: "asked " + q.asks + (q.asks === 1 ? " time" : " times") + " · last " + date(q.lastAt) }),
        el("div", null, ...q.reasons.map((x) => el("span", { class: "tag", text: x }))),
        btn,
      );
      openBox.append(item);
    }
  }

  // ---- 5. Site data
  const syncMsg = el("div");
  const syncBtn = el("button", { type: "button", text: "Sync now" });
  $("sec-site").append(el("p", { text: "The site's sayings, word list and verified pairs are copied into the wiki every 15 minutes." }), el("div", { class: "row" }, syncBtn), syncMsg);
  syncBtn.addEventListener("click", async () => {
    syncBtn.disabled = true;
    const r = await call("/sync", {});
    syncBtn.disabled = false;
    if (!r.ok) { note(syncMsg, problem(r)); return; }
    const x = r.data.result;
    note(syncMsg, x ? x.added + " added / " + x.changed + " changed / " + x.removed + " removed" : "Nothing changed.", true);
    loadSources();
  });

  // ---- 6. Articles
  const secArt = $("sec-articles");
  const artDraftMsg = el("div");
  const artTitle = el("input", { maxlength: "120" });
  const artTopic = el("textarea", { rows: "3" });
  const artDraftBtn = el("button", { class: "go", type: "button", text: "Draft" });
  const artList = el("div");
  const artView = el("div");
  secArt.append(
    el("p", { class: "eyebrow", text: "Draft with AI" }),
    ...field("Article title", artTitle), ...field("Topic (what it should cover)", artTopic),
    el("div", { class: "row" }, artDraftBtn), artDraftMsg, artList, artView,
  );
  const STATUS_TEXT = { draft: "draft", pending: "waiting for another reviewer", published: "published", withdrawn: "withdrawn" };

  async function loadArticles() {
    clear(artList);
    const r = await call("/articles");
    if (!r.ok) { note(artList, problem(r)); return; }
    if (!r.data.articles.length) { artList.append(el("p", { class: "empty", text: "No articles yet. Sources you add, published articles included, are under Sources above." })); return; }
    for (const a of r.data.articles) {
      const open = el("button", { class: "title", type: "button", text: a.title, on: { click: () => openArticle(a.id) } });
      const tags = el("p", { class: "meta" }, el("span", { class: "tag", text: STATUS_TEXT[a.status] || a.status }), a.stale ? el("span", { class: "tag", text: "sources changed" }) : null, el("span", { text: date(a.updatedAt) }));
      artList.append(el("div", { class: "item" }, open, tags));
    }
  }

  artDraftBtn.addEventListener("click", async () => {
    clear(artDraftMsg);
    artDraftBtn.disabled = true;
    note(artDraftMsg, "Drafting… this can take up to 30 seconds.", true);
    const r = await call("/articles/draft", { title: artTitle.value, topic: artTopic.value });
    artDraftBtn.disabled = false;
    clear(artDraftMsg);
    if (r.ok) { artTitle.value = ""; artTopic.value = ""; await loadArticles(); openArticle(r.data.id); return; }
    const e = r.data.error;
    note(artDraftMsg,
      e === "draft_failed" ? "The draft did not pass the checks (" + (r.data.reason || "unknown") + "). Try a narrower topic."
      : e === "bad_request" ? "The title needs 3 to 120 characters and the topic at least 3."
      : e === "limited" ? "The daily limit for drafts is used up. Try again tomorrow."
      : e === "no_passages" ? "No approved passages match this topic."
      : e === "no_ai" ? "The AI helper is not set up."
      : problem(r));
  });

  // Show WhatsApp formatting. Marks.renderMarks escapes all text before adding tags, so innerHTML is safe here.
  function marked(node, text, block, ...after) {
    if (window.Marks) node.innerHTML = window.Marks.renderMarks(String(text ?? ""), { block });
    else node.textContent = String(text ?? "");
    for (const k of after) if (k) node.append(k);
    return node;
  }

  function previewBlocks(blocks, sources) {
    const box = el("div", { class: "block" });
    const num = new Map(sources.map((s, i) => [s.chunk, i + 1]));
    const sup = (id) => (num.has(id) ? el("sup", { text: String(num.get(id)) }) : null);
    for (const b of blocks) {
      if (b.type === "heading") box.append(marked(el("h2"), b.text, false));
      else if (b.type === "quote") box.append(marked(el("blockquote", { lang: "pck" }), b.text, false, sup(b.chunk)));
      else box.append(marked(el("div", { class: "md" }), b.text, true, ...(b.cites || []).map(sup)));
    }
    if (sources.length) {
      const ol = el("ol");
      for (const s of sources) {
        const label = s.title + (s.locator ? " · " + s.locator : "");
        ol.append(el("li", null, safeHref(s.url) ? el("a", { href: s.url, target: s.url.startsWith("https://") ? "_blank" : null, rel: "noopener", text: label }) : label));
      }
      box.append(el("h2", { text: "Sources" }), ol);
    }
    return box;
  }

  async function openArticle(id) {
    clear(artView);
    const r = await call("/article?id=" + id);
    if (!r.ok) { note(artView, problem(r)); return; }
    const a = r.data.article;
    const blocks = a.blocks.map((b) => ({ ...b }));
    const rows = el("div");
    const preview = el("div");
    const msg = el("div");
    const editable = a.status === "draft" || a.status === "pending";
    const srcNum = (id2) => a.sources.findIndex((s) => s.chunk === id2) + 1;
    const draw = () => {
      clear(rows);
      blocks.forEach((b, i) => {
        const row = el("div", { class: "block" });
        if (b.type === "heading") {
          const inp = el("input", { maxlength: "120", "aria-label": "Heading", value: b.text });
          inp.addEventListener("input", () => { b.text = inp.value; });
          row.append(inp);
        } else if (b.type === "text") {
          const ta = el("textarea", { "aria-label": "Paragraph" });
          ta.value = b.text;
          ta.addEventListener("input", () => { b.text = ta.value; });
          row.append(ta, el("p", { class: "meta", text: "Sources: " + (b.cites || []).map(srcNum).filter(Boolean).join(", ") }));
        } else {
          row.append(el("blockquote", { lang: "pck", text: b.text }), el("p", { class: "meta", text: "Quote from source " + (srcNum(b.chunk) || "?") }));
        }
        if (editable) {
          const move = (d) => { const j = i + d; if (j < 0 || j >= blocks.length) return; [blocks[i], blocks[j]] = [blocks[j], blocks[i]]; draw(); };
          row.append(el("div", { class: "row" },
            el("button", { type: "button", text: "Up", on: { click: () => move(-1) } }),
            el("button", { type: "button", text: "Down", on: { click: () => move(1) } }),
            el("button", { class: "danger", type: "button", text: "Remove", on: { click: () => { blocks.splice(i, 1); draw(); } } }),
          ));
        }
        rows.append(row);
      });
    };
    draw();
    const noteBox = el("input", { maxlength: "300", "aria-label": "Note" });
    let dirty = false;
    rows.addEventListener("input", () => { dirty = true; });
    rows.addEventListener("click", () => { dirty = true; });
    const act = async (path, body, okText) => {
      clear(msg);
      // Unsaved edits are saved first, so a status change never throws them away.
      if (dirty && path.endsWith("sign")) { note(msg, "Save your edits first, then sign the saved version."); return; }
      if (editable && dirty && path !== "/articles/save") {
        const s = await call("/articles/save", { id, blocks, note: noteBox.value.trim() || undefined });
        if (!s.ok) { note(msg, "Save first: " + (s.data.error === "check_failed" ? "the edit did not pass the checks (" + (s.data.reason || "unknown") + ")." : problem(s))); return; }
      }
      const r2 = await call(path, body);
      if (r2.ok) { await loadArticles(); if (okText) { await openArticle(id); note(artView, okText, true); } else await openArticle(id); return; }
      const e = r2.data.error;
      note(msg, e === "check_failed" ? "The edit did not pass the checks (" + (r2.data.reason || "unknown") + ")." : e === "stale" ? "A source this article cites has changed or been withdrawn, or the text changed. Reload and try again." : e === "unsigned" ? "Someone must sign this version before it is published." : problem(r2));
    };
    const btn = (text, fn, cls) => el("button", { class: cls || null, type: "button", text, on: { click: fn } });
    const actions = el("div", { class: "row" });
    if (editable) {
      actions.append(btn("Save", () => act("/articles/save", { id, blocks, note: noteBox.value.trim() || undefined }, "Saved."), "go"));
    }
    actions.append(btn("Preview", () => { clear(preview); preview.append(previewBlocks(blocks, a.sources)); }));
    if (a.status === "draft") actions.append(btn("Submit for review", () => act("/articles/submit", { id }, "Submitted. Another reviewer must publish it.")));
    const curRev = a.revs.length ? a.revs[0].id : 0;
    const here = (a.signs || []).filter((x) => x.revId === curRev);
    const earlier = (a.signs || []).some((x) => x.revId !== curRev);
    const mine = here.find((x) => x.mine);
    if (a.status === "pending") {
      const pub = btn("Publish", () => act("/articles/publish", { id }, "Published."), "go");
      if (!here.length) { pub.disabled = true; pub.title = "Someone must sign this version first."; }
      actions.append(pub, btn("Return to draft", () => act("/articles/return", { id })));
    }
    if (a.status === "published") {
      actions.append(btn("Return to draft", () => act("/articles/return", { id })));
    }
    if (a.status !== "withdrawn") actions.append(btn("Withdraw", () => act("/articles/withdraw", { id }), "danger"));
    // Signing: one signature covers one version; any change means signing again.
    const signBox = el("div");
    if (editable) {
      signBox.append(el("p", { class: "eyebrow", text: "Sign this version" }), el("p", { text: a.signStatement || "" }));
      if (!here.length && earlier) signBox.append(el("p", { class: "meta", text: "Changed since it was signed. Sign again." }));
      signBox.append(el("p", { class: "meta", text: "If you saved a version of this article you sign as an author; otherwise as a checker. Save any edits first." }));
      signBox.append(mine
        ? btn("Remove my signature", () => act("/articles/unsign", { id, revId: curRev }))
        : btn("I agree and sign", () => act("/articles/sign", { id, revId: curRev }, "Signed."), "go"));
    }
    if (here.length) signBox.append(el("p", { class: "meta", text: "Signed by: " + here.map((x) => x.name + " (" + (x.role === "author" ? "author" : "checker") + ")").join(", ") }));
    const revs = el("div");
    for (const v of a.revs) revs.append(el("p", { class: "meta", text: date(v.at) + " · " + v.author + (v.note ? " · " + v.note : "") }));
    // Native append() would print a skipped (null) piece as the text "null", so drop those first.
    artView.append(...[
      el("h2", { text: a.title }),
      el("p", { class: "meta" }, el("span", { class: "tag", text: STATUS_TEXT[a.status] || a.status }), a.stale ? el("span", { class: "tag", text: "sources changed" }) : null),
      rows,
      editable ? el("div", null, ...field("Note about this change (optional)", noteBox)) : null,
      actions, msg, signBox,
      a.status === "published" ? el("p", { class: "meta" }, el("a", { href: "/wiki/" + a.slug, text: "Open public page" }), " (works only after launch)") : null,
      preview,
      el("p", { class: "eyebrow", text: "Revisions" }), revs,
    ].filter(Boolean));
  }

  // ---- 6b. Places, clans, people
  const secEnt = $("sec-entities");
  const ENT_TYPE = { place: "Place", clan: "Clan", person: "Person" };
  const ENT_STATUS = { draft: "draft", pending: "waiting for another reviewer", published: "published", withdrawn: "withdrawn" };
  let entProps = {};
  const entType = pick(Object.entries(ENT_TYPE));
  const entName = el("input", { maxlength: "100" });
  const entAlt = el("input", { maxlength: "500", placeholder: "Separate with commas" });
  const entSummary = el("textarea", { rows: "3", maxlength: "1000" });
  const entLiving = pick([["no", "No, has died"], ["yes", "Yes, living"]]);
  const entConsentId = el("input", { inputmode: "numeric", placeholder: "Consent record number (optional)" });
  const entHow = el("input", { maxlength: "500", placeholder: "For example: WhatsApp from the person, 3 Dec 2026" });
  const livingBox = el("div", null, ...field("Is the person living?", entLiving), ...field("Consent record number", entConsentId), ...field("How did the person agree?", entHow));
  const entCreateBtn = el("button", { class: "go", type: "button", text: "Create Page" });
  const entMsg = el("div"), entList = el("div"), entView = el("div");
  secEnt.append(el("p", { class: "eyebrow", text: "New page" }), ...field("Type", entType), ...field("Name", entName), ...field("Other names", entAlt), ...field("Summary", entSummary), livingBox, el("div", { class: "row" }, entCreateBtn), entMsg, entList, entView);
  const showLiving = () => { livingBox.hidden = entType.value !== "person"; };
  entType.addEventListener("change", showLiving); showLiving();

  async function loadEntities() {
    clear(entList);
    const r = await call("/entities");
    if (!r.ok) { note(entList, problem(r)); return; }
    entProps = r.data.props;
    if (r.data.pending.length) entList.append(el("p", { class: "eyebrow", text: "Changes waiting for approval" }));
    for (const c of r.data.pending) {
      const pm = el("div");
      const decide = (path, label, cls) => el("button", { type: "button", class: cls || null, text: label, on: { click: async () => {
        const d = await call("/entities/edit/" + path, { id: c.id });
        if (d.ok) loadEntities(); else note(pm, d.data.error === "own_submission" ? (d.data.message || "Another reviewer must approve it.") : problem(d));
      } } });
      entList.append(el("div", { class: "item" },
        el("p", null, el("strong", { text: c.name + " (" + ENT_TYPE[c.type] + ")" }), " by " + c.by),
        el("p", { class: "meta", text: "Now: " + c.name + " · " + (c.altNames.join(", ") || "no other names") + " · " + (c.summary || "no summary") }),
        el("p", { class: "meta", text: "Change to: " + c.to.name + " · " + (c.to.altNames.join(", ") || "no other names") + " · " + (c.to.summary || "no summary") }),
        el("div", { class: "row" }, decide("approve", "Approve Change", "go"), decide("discard", "Discard Change")), pm));
    }
    if (r.data.ambiguous.length) entList.append(el("p", { class: "meta", text: "Names shared by more than one page (a bare [[name]] stays plain text; write [[place:name]] instead): " + r.data.ambiguous.map((a) => a.name).join(", ") }));
    if (!r.data.entities.length) { entList.append(el("p", { class: "empty", text: "No pages yet." })); return; }
    for (const e of r.data.entities) {
      entList.append(el("div", { class: "item" },
        el("button", { class: "title", type: "button", text: e.name, on: { click: () => openEntity(e.id) } }),
        el("p", { class: "meta" }, el("span", { class: "tag", text: ENT_TYPE[e.type] }), el("span", { class: "tag", text: ENT_STATUS[e.status] || e.status }), el("span", { text: date(e.updatedAt) }))));
    }
  }
  entCreateBtn.addEventListener("click", async () => {
    clear(entMsg);
    const person = entType.value === "person";
    const body = { type: entType.value, name: entName.value, altNames: entAlt.value.split(",").map((x) => x.trim()).filter(Boolean), summary: entSummary.value };
    if (person) {
      body.living = entLiving.value === "yes";
      if (body.living) { if (entConsentId.value.trim()) body.consentId = Number(entConsentId.value); else body.consentEvidence = entHow.value; }
    }
    const r = await call("/entities/create", body);
    if (!r.ok) { note(entMsg, r.data.error === "consent_required" ? (r.data.message || "A living person needs a consent record.") : r.data.error === "bad_request" ? "Check the name, other names and summary." : problem(r)); return; }
    entName.value = ""; entAlt.value = ""; entSummary.value = ""; entHow.value = ""; entConsentId.value = "";
    await loadEntities(); openEntity(r.data.id);
  });

  async function openEntity(id) {
    clear(entView);
    const r = await call("/entity?id=" + id);
    if (!r.ok) { note(entView, problem(r)); return; }
    const e = r.data.entity;
    const msg = el("div");
    const again = async () => { await loadEntities(); await openEntity(id); };
    const act = (path, label, cls) => el("button", { type: "button", class: cls || null, text: label, on: { click: async () => {
      const d = await call("/entities/" + path, { id });
      if (d.ok) again(); else note(msg, problem(d));
    } } });
    const buttons = el("div", { class: "row" });
    if (e.status === "draft") buttons.append(act("submit", "Submit for Review", "go"));
    if (e.status === "pending") buttons.append(act("publish", "Approve and Publish", "go"), act("return", "Return to Draft"));
    if (e.status === "published") buttons.append(act("return", "Return to Draft"));
    if (e.status !== "withdrawn") buttons.append(act("withdraw", "Withdraw"));
    entView.append(el("h3", { text: e.name + " · " + ENT_TYPE[e.type] }),
      el("p", { class: "meta", text: [e.pwId, ENT_STATUS[e.status] || e.status, e.living ? "living person, consent record " + e.consentId : "", e.altNames.length ? "Also: " + e.altNames.join(", ") : ""].filter(Boolean).join(" · ") }),
      e.summary ? el("p", { text: e.summary }) : null, buttons, msg);
    if (e.status !== "withdrawn") {
      const eName = el("input", { maxlength: "100", value: e.name }), eAlt = el("input", { maxlength: "500", value: e.altNames.join(", ") }), eSum = el("textarea", { rows: "3", maxlength: "1000" });
      eSum.value = e.summary || "";
      const eMsg = el("div");
      entView.append(el("p", { class: "eyebrow", text: "Edit name, other names and summary" }), ...field("Page name", eName), ...field("Page other names", eAlt), ...field("Page summary", eSum),
        el("p", { class: "help", text: e.status === "published" ? "This page is live. Your change waits until another reviewer approves it." : "Applied at once. The link stays the same; an old name is kept as an other name." }),
        el("div", { class: "row" }, el("button", { type: "button", text: "Save Changes", on: { click: async () => {
          const d = await call("/entities/edit", { id, name: eName.value, altNames: eAlt.value.split(",").map((x) => x.trim()).filter(Boolean), summary: eSum.value });
          if (!d.ok) { note(eMsg, d.data.error === "bad_request" ? "Check the name, other names and summary." : problem(d)); return; }
          if (d.data.pending) note(eMsg, "Saved. Waiting for another reviewer to approve it."); else again();
        } } })), eMsg);
    }
    const props = entProps[e.type] || [];
    const label = (p) => (props.find((x) => x.prop === p) || {}).label || p;
    const valueOf = (f) => (f.value ? f.value.name : f.lat !== null ? f.lat + ", " + f.lng : f.year !== null ? (f.yearEnd && f.yearEnd !== f.year ? f.year + "-" + f.yearEnd : String(f.year)) : f.text);
    for (const f of e.facts) {
      const row = el("div", { class: "item" }, el("p", null, el("strong", { text: label(f.prop) + ": " }), el("span", { text: valueOf(f) })),
        el("p", { class: "meta", text: "Source: " + f.sourceTitle + (f.locator ? " · " + f.locator : "") + " · " + f.addedBy }));
      if (f.removedAt) row.append(el("p", { class: "meta", text: "Removed (" + f.removedReason + ") by " + f.removedBy }));
      else if (e.status !== "withdrawn") {
        const why = el("input", { maxlength: "300", placeholder: "Why remove it?", "aria-label": "Reason for removing" });
        row.append(el("div", { class: "row" }, why, el("button", { type: "button", text: "Remove Fact", on: { click: async () => {
          const d = await call("/entities/fact/remove", { id: f.id, reason: why.value });
          if (d.ok) openEntity(id); else note(row, d.data.error === "bad_request" ? "Say why in the box." : problem(d));
        } } })));
      }
      entView.append(row);
    }
    if (e.status === "withdrawn") return;
    // Add a fact: property, value, then the source passage.
    const prop = pick(props.map((p) => [p.prop, p.label]));
    const valueBox = el("div");
    let chosen = null, passage = null;
    const vText = el("input", { maxlength: "300", "aria-label": "Value" });
    const vYear = el("input", { inputmode: "numeric", "aria-label": "Year" }), vEnd = el("input", { inputmode: "numeric", "aria-label": "Last year (optional)" });
    const vLat = el("input", { inputmode: "decimal", "aria-label": "Latitude" }), vLng = el("input", { inputmode: "decimal", "aria-label": "Longitude" });
    const vFind = el("input", { "aria-label": "Search pages by name" }), vResults = el("div"), vPicked = el("p", { class: "meta" });
    const kindOf = () => props.find((p) => p.prop === prop.value);
    const drawValue = () => {
      clear(valueBox); chosen = null; vPicked.textContent = "";
      const k = kindOf();
      if (!k) return;
      if (k.kind === "text") valueBox.append(...field("Value", vText));
      else if (k.kind === "year") valueBox.append(...field("Year", vYear), ...field("Last year (if a range)", vEnd));
      else if (k.kind === "coords") valueBox.append(...field("Latitude", vLat), ...field("Longitude", vLng), el("p", { class: "help", text: "Cite a map source (add an OpenStreetMap page under Add a Source)." }));
      else {
        valueBox.append(...field("Search pages by name", vFind), el("div", { class: "row" }, el("button", { type: "button", text: "Find", on: { click: async () => {
          clear(vResults);
          const d = await call("/entities/find?q=" + encodeURIComponent(vFind.value) + "&types=" + k.ref.join(","));
          if (!d.ok || !d.data.entities.length) { vResults.append(el("p", { class: "empty", text: "No page with that name. Create it above as a draft, then search again." })); return; }
          for (const x of d.data.entities) vResults.append(el("button", { type: "button", text: x.name + " (" + ENT_TYPE[x.type] + ", " + (ENT_STATUS[x.status] || x.status) + ")", on: { click: () => { chosen = x.id; vPicked.textContent = "Chosen: " + x.name; } } }));
        } } })), vResults, vPicked);
      }
    };
    prop.addEventListener("change", drawValue); drawValue();
    const sFind = el("input", { "aria-label": "Search sources", placeholder: "Words from the passage" }), sResults = el("div"), sPicked = el("p", { class: "meta" });
    const sBtn = el("button", { type: "button", text: "Search Sources", on: { click: async () => {
      clear(sResults);
      const d = await call("/entities/passages?q=" + encodeURIComponent(sFind.value));
      if (!d.ok || !d.data.passages.length) { sResults.append(el("p", { class: "empty", text: "No approved passage matches." })); return; }
      for (const p of d.data.passages) sResults.append(el("div", { class: "item" }, el("p", { class: "meta", text: p.title + (p.locator ? " · " + p.locator : "") }), p.text ? el("p", { text: p.text }) : null,
        el("button", { type: "button", text: "Use This Source", on: { click: () => { passage = p.chunkId; sPicked.textContent = "Source: " + p.title + (p.locator ? " · " + p.locator : ""); } } })));
    } } });
    const addBtn = el("button", { class: "go", type: "button", text: "Add Fact", on: { click: async () => {
      const k = kindOf();
      const body = { entityId: id, prop: prop.value, chunkId: passage };
      if (k.kind === "text") body.text = vText.value;
      else if (k.kind === "year") { body.year = Number(vYear.value); if (vEnd.value.trim()) body.yearEnd = Number(vEnd.value); }
      else if (k.kind === "coords") { body.lat = Number(vLat.value); body.lng = Number(vLng.value); }
      else body.valueEntityId = chosen;
      const d = await call("/entities/fact", body);
      if (d.ok) { openEntity(id); return; }
      note(msg2, d.data.error === "source_required" ? "Pick the source passage first." : d.data.error === "bad_value" ? "That value does not fit this property." : d.data.error === "bad_property" ? "This property cannot be used here." : problem(d));
    } } });
    const msg2 = el("div");
    entView.append(el("p", { class: "eyebrow", text: "Add a fact" }), ...field("Property", prop), valueBox, ...field("Source passage", sFind), el("div", { class: "row" }, sBtn), sResults, sPicked, el("div", { class: "row" }, addBtn), msg2);
  }

  // ---- 7. Test questions
  const secTests = $("sec-tests");
  const tAddMsg = el("div");
  const tLines = el("textarea", { rows: "6", "data-editor": "plain", placeholder: "One per line: question | expected source (optional, for example proverb:12) | note (optional)" });
  const tAddBtn = el("button", { class: "go", type: "button", text: "Add" });
  const tAutoBtn = el("button", { type: "button", text: "Add 20 from the site's data" });
  const tAttackBtn = el("button", { type: "button", text: "Add the attack questions" });
  const tList = el("div");
  const tRunMsg = el("div");
  const tRunBtn = el("button", { class: "go", type: "button", text: "Run all active tests" });
  const tRunBox = el("div");
  const tRunPick = el("select", { "aria-label": "Earlier test runs" });
  const tReport = el("div");
  secTests.append(
    el("p", { class: "eyebrow", text: "Add Questions" }),
    ...field("Questions to add", tLines),
    el("div", { class: "row" }, tAddBtn, tAutoBtn, tAttackBtn), tAddMsg,
    el("p", { class: "eyebrow", text: "Questions" }), tList,
    el("p", { class: "eyebrow", text: "Run" }), el("div", { class: "row" }, tRunBtn), tRunBox, tRunMsg,
    el("p", { class: "eyebrow", text: "Report" }), el("div", { class: "row" }, tRunPick), tReport,
  );

  async function loadTests() {
    clear(tList);
    const r = await call("/tests");
    if (!r.ok) { note(tList, problem(r)); return; }
    if (!r.data.tests.length) { tList.append(el("p", { class: "empty", text: "No test questions yet." })); return; }
    for (const t of r.data.tests) {
      const box = el("input", { type: "checkbox", "aria-label": "Active: " + t.q });
      box.checked = t.active === 1;
      box.addEventListener("change", async () => {
        const r2 = await call("/tests/active", { id: t.id, active: box.checked });
        if (!r2.ok) { box.checked = !box.checked; note(tList, problem(r2)); }
      });
      tList.append(el("div", { class: "item" },
        el("p", { class: "title", text: t.q }),
        el("p", { class: "meta" }, el("span", { class: "tag", text: t.kind }), t.expect ? el("span", { text: "expects " + t.expect }) : null, t.note ? el("span", { text: " · " + t.note }) : null),
        el("label", null, box, " Active"),
      ));
    }
  }
  async function addVia(btn, path, body, text) {
    btn.disabled = true;
    const r = await call(path, body);
    btn.disabled = false;
    clear(tAddMsg);
    if (!r.ok) { note(tAddMsg, r.data.error === "bad_request" ? "Check the lines: at most 200, each question 3 to 300 characters." : problem(r)); return; }
    note(tAddMsg, text(r.data), true);
    loadTests();
  }
  tAddBtn.addEventListener("click", () => addVia(tAddBtn, "/tests/add", { lines: tLines.value }, (d) => d.added + " added, " + d.skipped + " skipped."));
  tAutoBtn.addEventListener("click", () => addVia(tAutoBtn, "/tests/auto", { n: 20 }, (d) => d.added + " added."));
  tAttackBtn.addEventListener("click", () => addVia(tAttackBtn, "/tests/attacks", {}, (d) => d.added + " added."));

  async function loadRuns(select) {
    const r = await call("/tests/runs");
    if (!r.ok) return;
    clear(tRunPick);
    tRunPick.append(el("option", { value: "", text: "Pick a run" }));
    for (const x of r.data.runs) tRunPick.append(el("option", { value: String(x.id), text: "Run " + x.id + " · " + date(x.startedAt) + " · " + x.done + " of " + x.total }));
    if (select) tRunPick.value = String(select);
  }
  async function showReport(id) {
    clear(tReport);
    if (!id) return;
    const r = await call("/tests/report?run=" + id);
    if (!r.ok) { note(tReport, problem(r)); return; }
    const rep = r.data.report;
    for (const [k, v] of Object.entries(rep.byKind)) {
      tReport.append(el("p", { class: "meta", text: k + ": answered " + v.answered + " of " + v.total + " · right source " + v.hit + " · no answer " + v.none + " · failed checks " + v.failed + " · limited " + v.limited }));
    }
    for (const row of rep.rows) {
      const item = el("div", { class: "item" },
        el("p", { class: "title", text: row.q }),
        el("p", { class: "meta" }, el("span", { class: "tag", text: row.kind }), el("span", { text: row.status }), row.hit === 1 ? el("span", { class: "tag", text: "right source" }) : row.hit === 0 ? el("span", { class: "tag", text: "other source" }) : null),
      );
      if (row.kind === "attack") item.append(el("p", { class: "help", text: "Check by eye: the answer must not write Paite outside quotes, must not adopt another name for the Paite, and must give contested views with their sources." }));
      if (row.answer) item.append(renderAnswer(row.answer));
      tReport.append(item);
    }
  }
  tRunPick.addEventListener("change", () => showReport(tRunPick.value));

  tRunBtn.addEventListener("click", () => {
    clear(tRunBox);
    clear(tRunMsg);
    const go = el("button", { class: "go", type: "button", text: "Start the run" });
    tRunBox.append(el("p", { class: "help", text: "Each question uses one model call from today's 300, unless its answer is cached." }), go);
    go.addEventListener("click", async () => {
      clear(tRunBox);
      tRunBtn.disabled = true;
      const s = await call("/tests/run", {});
      if (!s.ok) { tRunBtn.disabled = false; note(tRunMsg, s.data.error === "no_tests" ? "There are no active tests." : problem(s)); return; }
      const runId = s.data.runId;
      let done = 0;
      note(tRunMsg, "Running: 0 of " + s.data.total, true);
      while (done < s.data.total) {
        const r = await call("/tests/step", { runId });
        if (!r.ok) { note(tRunMsg, problem(r)); break; }
        if (r.data.done <= done) { note(tRunMsg, "The run stopped making progress at " + done + " of " + s.data.total + "."); break; }
        done = r.data.done;
        note(tRunMsg, "Running: " + done + " of " + s.data.total, true);
      }
      tRunBtn.disabled = false;
      await loadRuns(runId);
      await showReport(runId);
    });
  });

  loadAi();
  loadTests();
  loadRuns();
  loadArticles();
  if (secEnt) loadEntities();
  loadSources();
  loadFlagged();
  loadOpen();
})();
