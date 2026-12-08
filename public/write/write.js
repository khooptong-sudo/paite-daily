// Writer workspace: sign in, write, submit for review, see stats. One page, built with the DOM
// (textContent only); the editor script renders the live preview itself.
(() => {
  "use strict";
  const $app = document.getElementById("app");
  const $status = document.getElementById("status");
  const KINDS = [["article", "Article"], ["poem", "Poem"], ["story", "Story"], ["note", "Note"]];
  const LANGS = [["pck", "Paite"], ["en", "English"], ["mixed", "Both"]];
  const ERR = {
    bad_login: "That email and password do not match.",
    verify_email: "Please confirm your email first. Use the banner at the top to get a new link.",
    rate_limited: "Too many tries. Please wait a little and try again.",
    blocked: "This account cannot be used.",
  };
  let me = null, pieces = [], oral = [], tab = "draft";

  const el = (tag, props, ...kids) => {
    const n = document.createElement(tag);
    if (props) for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === "text") n.textContent = v;
      else if (k === "class") n.className = v;
      else if (k === "on") for (const [ev, fn] of Object.entries(v)) n.addEventListener(ev, fn);
      else if (k === "value") n.value = v;
      else n.setAttribute(k, v === true ? "" : v);
    }
    for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) n.append(k);
    return n;
  };
  const clear = (n) => { while (n.firstChild) n.removeChild(n.firstChild); };
  const store = (fn) => { try { return fn(); } catch { return null; } };
  const say = (msg, bad) => { $status.textContent = msg || ""; $status.className = "status" + (bad ? " err" : ""); };
  // ?next=/writings/<slug> (from the comment box): remembered in this tab so it survives create-account -> confirm-email.
  const NEXT = "writeNext";
  const rememberNext = () => store(() => { const n = window.WriteNext.safe(new URLSearchParams(location.search).get("next")); if (n) sessionStorage.setItem(NEXT, n); });
  const takeNext = () => store(() => { const n = window.WriteNext.safe(sessionStorage.getItem(NEXT)); sessionStorage.removeItem(NEXT); return n; });
  const when = (ms) => (ms ? new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "");

  async function call(path, body) {
    const init = body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
    let r;
    try { r = await fetch("/write/api/" + path, init); } catch { return { ok: false, status: 0, data: { error: "network" } }; }
    let data = {};
    try { data = await r.json(); } catch { /* not JSON */ }
    return { ok: r.ok, status: r.status, data };
  }
  const problem = (r) => ERR[r.data.error] || r.data.message || (r.status === 0 ? "No connection. Please try again." : "Something went wrong. Please try again.");

  // ---- Turnstile (Create Account only). write.js runs before the Turnstile script, so onload finds this.
  const tsReady = new Promise((res) => { if (window.turnstile) res(); else window.onTurnstileLoad = res; });
  const siteKey = () => document.documentElement.dataset.sitekey || document.body.dataset.sitekey || "";
  function mountTurnstile(box) {
    const h = { token: "", id: null };
    tsReady.then(() => {
      if (!box.isConnected) return;
      h.id = window.turnstile.render(box, {
        sitekey: siteKey(),
        callback: (v) => { h.token = v; },
        "expired-callback": () => { h.token = ""; },
        "error-callback": () => { h.token = ""; },
      });
    });
    h.reset = () => { h.token = ""; if (h.id !== null && window.turnstile) window.turnstile.reset(h.id); };
    return h;
  }

  const field = (label, control, hint) => el("label", null, label, control, hint ? el("span", { class: "muted", text: hint }) : null);
  const input = (props) => el("input", { "data-editor": "off", autocomplete: "off", ...props });

  // ---- Signed out
  function viewAuth(mode, resetToken) {
    clear($app);
    const card = el("section", { class: "card" });
    if (resetToken) {
      const pw = input({ type: "password", required: true, minlength: 8, maxlength: 200, autocomplete: "new-password" });
      card.append(el("h2", { text: "Choose a New Password" }), el("form", { on: { submit: async (e) => {
        e.preventDefault();
        const r = await call("password", { token: resetToken, password: pw.value });
        if (!r.ok) return say("This link has expired or was already used. Ask for a new one under Forgot Password.", true);
        store(() => history.replaceState(null, "", location.pathname));
        boot();
      } } }, field("New Password (8 or more characters)", pw), el("div", { class: "actions" }, el("button", { type: "submit", class: "primary", text: "Save Password" }))));
      $app.append(card);
      return;
    }
    const tabs = el("div", { class: "tabs", role: "tablist" }, [["in", "Sign In"], ["up", "Create Account"], ["lost", "Forgot Password"]].map(([k, t]) =>
      el("button", { type: "button", role: "tab", "aria-selected": String(mode === k), text: t, on: { click: () => { say(""); viewAuth(k); } } })));
    const email = input({ type: "email", required: true, maxlength: 200, autocomplete: "email", inputmode: "email" });
    let form;
    if (mode === "in") {
      const pw = input({ type: "password", required: true, maxlength: 200, autocomplete: "current-password" });
      form = el("form", { on: { submit: async (e) => {
        e.preventDefault();
        const r = await call("login", { email: email.value.trim(), password: pw.value });
        if (!r.ok) return say(problem(r), true);
        say(""); boot(true);
      } } }, field("Email", email), field("Password", pw), el("div", { class: "actions" }, el("button", { type: "submit", class: "primary", text: "Sign In" })));
    } else if (mode === "up") {
      const name = input({ required: true, minlength: 2, maxlength: 60, autocomplete: "name" });
      const pw = input({ type: "password", required: true, minlength: 8, maxlength: 200, autocomplete: "new-password" });
      const slot = el("div", { class: "tsbox" });
      const ts = mountTurnstile(slot);
      form = el("form", { on: { submit: async (e) => {
        e.preventDefault();
        if (!ts.token) return say("Please wait for the check below to finish, then try again.", true);
        const r = await call("signup", { email: email.value.trim(), name: name.value.trim(), password: pw.value, turnstileToken: ts.token });
        if (!r.ok) { ts.reset(); return say(problem(r), true); }
        say("Welcome. Check your email for a link to confirm your address."); boot();
      } } }, field("Name", name, "Shown with your writing."), field("Email", email), field("Password (8 or more characters)", pw), slot,
        el("div", { class: "actions" }, el("button", { type: "submit", class: "primary", text: "Create Account" })));
    } else {
      form = el("form", { on: { submit: async (e) => {
        e.preventDefault();
        await call("link", { email: email.value.trim(), purpose: "reset" });
        // The same words whether or not the address has an account (accounts stay private), plus the way forward for anyone without one.
        say("If there's an account for this address, a link to choose a new password is on its way. No account yet? Create one below. Reviewers: reset your password on the reviewer sign-in page.");
        if (!form.querySelector(".no-acct")) form.append(el("p", { class: "no-acct" }, el("a", { href: "/write/?mode=up", text: "Create an account →" })));
      } } }, field("Email", email), el("div", { class: "actions" }, el("button", { type: "submit", class: "primary", text: "Send Reset Link" })));
    }
    card.append(tabs, form, el("p", { class: "muted" }, el("a", { href: "/signin?next=/write/", text: "More ways to sign in: Google, Facebook →" })));
    $app.append(card);
  }

  // ---- Signed in: shell
  function shell(...kids) {
    clear($app);
    $app.append(el("div", { class: "bar" },
      el("p", { class: "muted", text: "Signed in as " + me.name }),
      el("div", { class: "tabs" },
        el("button", { type: "button", text: "My Writing", on: { click: viewList } }),
        el("button", { type: "button", text: "Profile", on: { click: viewProfile } }),
        el("button", { type: "button", text: "Sign Out", on: { click: async () => { await call("logout", {}); me = null; viewAuth("in"); } } }))));
    if (me.email && !me.verified) {
      $app.append(el("div", { class: "banner" }, el("p", { text: "Please confirm your email. You can write now, but you need to confirm it before you submit." }),
        el("div", { class: "actions" }, el("button", { type: "button", text: "Send the Link Again", on: { click: async () => {
          await call("link", { email: me.email, purpose: "verify" });
          say("A new link is on its way to " + me.email + ".");
        } } }))));
    }
    $app.append(...kids);
  }

  // ---- My Writing
  const TABS = [["draft", "Drafts"], ["pending", "In Review"], ["published", "Published"], ["returned", "Returned"]];
  const bucket = (p) => (p.status === "rejected" || p.status === "withdrawn" ? "returned" : p.status);

  async function viewList() {
    const r = await call("pieces");
    if (r.status === 401) { me = null; return viewAuth("in"); }
    if (!r.ok) return say(problem(r), true);
    pieces = Array.isArray(r.data) ? r.data : r.data.pieces || [];
    const o = await call("oral");
    oral = o.ok && Array.isArray(o.data.items) ? o.data.items : [];
    drawList();
  }
  const ORAL_STATUS = { uploading: "Sending", pending: "In Review", accepted: "Accepted", rejected: "Not Accepted", withdrawn: "Withdrawn" };
  // Plays your own recording part after part with one audio element (any status but withdrawn).
  let own = null;
  function playOwn(o, btn) {
    if (own) { own.pause(); own.remove(); }
    let n = 1;
    const a = el("audio", { controls: "", preload: "auto" });
    own = a;
    const load = () => { a.src = "/write/api/oral/" + o.id + "/part/" + n; a.load(); };
    a.addEventListener("ended", () => { if (n < o.have) { n++; load(); a.play().catch(() => {}); } });
    a.addEventListener("error", () => { if (n < o.have) { n++; load(); a.play().catch(() => {}); } });
    btn.closest(".item").append(a);
    load(); a.play().catch(() => {});
  }
  function oralCard() {
    const list = el("ul", { class: "list" });
    if (!oral.length) list.append(el("li", { class: "muted", text: "No recordings yet." }));
    for (const o of oral) {
      const meta = [when(o.recordedAt), o.status === "uploading" && o.expected ? o.have + " of " + o.expected + " parts sent" : null, o.note].filter(Boolean).join(" · ");
      list.append(el("li", { class: "item" }, el("h3", { text: o.speaker + (o.village ? ", " + o.village : "") }),
        el("div", null, el("span", { class: "tag", text: ORAL_STATUS[o.status] || o.status })), el("p", { class: "meta", text: meta }),
        el("div", { class: "actions" },
          o.url ? el("a", { class: "back", href: o.url, text: "Listen" }) : null,
          o.status !== "withdrawn" && o.have ? el("button", { type: "button", text: "Play", on: { click: (e) => playOwn(o, e.currentTarget) } }) : null,
          o.status !== "withdrawn" ? el("button", { type: "button", class: "danger", text: "Withdraw", on: { click: async () => {
            if (!confirm("Hide this recording? The elder's agreement is marked withdrawn. The audio stays in the archive copy.")) return;
            const r = await call("oral/" + o.id + "/withdraw", {});
            if (!r.ok) return say(problem(r), true);
            viewList();
          } } }) : null)));
    }
    return el("section", { class: "card" },
      el("div", { class: "bar" }, el("h2", { text: "Oral Recordings" }), el("a", { class: "btn primary", href: "/record/", text: "Record an Elder" })),
      el("p", { class: "meta", text: "Record an elder telling their story. A reviewer listens before anything is public." }), list);
  }
  function drawList() {
    const list = el("ul", { class: "list" });
    const mine = pieces.filter((p) => bucket(p) === tab);
    if (!mine.length) list.append(el("li", { class: "muted", text: "Nothing here yet." }));
    for (const p of mine) {
      const tags = [el("span", { class: "tag", text: (KINDS.find((k) => k[0] === p.kind) || [0, p.kind])[1] })];
      if (p.hasPendingEdit) tags.push(el("span", { class: "tag hot", text: "Edit Waiting" }));
      if (p.status === "withdrawn") tags.push(el("span", { class: "tag", text: "Withdrawn" }));
      const meta = p.status === "published"
        ? `Published ${when(p.publishedAt)} · ${p.reads || 0} reads · ${p.comments || 0} comments`
        : "Updated " + when(p.updatedAt);
      list.append(el("li", { class: "item" }, el("h3", { text: p.title || "Untitled" }), el("div", null, tags), el("p", { class: "meta", text: meta }),
        el("div", { class: "actions" },
          el("button", { type: "button", text: p.status === "pending" ? "View" : "Open", on: { click: () => openPiece(p.id) } }),
          p.status === "published" ? el("button", { type: "button", text: "Stats", on: { click: () => viewStats(p) } }) : null,
          p.status === "published" && p.slug ? el("a", { class: "back", href: "/writings/" + p.slug, text: "Read" }) : null)));
    }
    const tabBar = el("div", { class: "tabs", role: "tablist" }, TABS.map(([k, t]) => {
      const n = pieces.filter((p) => bucket(p) === k).length;
      return el("button", { type: "button", role: "tab", "aria-selected": String(tab === k), on: { click: () => { tab = k; drawList(); } } }, t, el("small", { text: String(n) }));
    }));
    shell(el("section", { class: "card" },
      el("div", { class: "bar" }, el("h2", { text: "My Writing" }), el("button", { type: "button", class: "primary", text: "New Piece", on: { click: () => viewEditor(null) } })),
      tabBar, list), oralCard());
  }
  async function openPiece(id) {
    const r = await call("piece?id=" + encodeURIComponent(id));
    if (!r.ok) return say(problem(r), true);
    viewEditor(r.data.piece || r.data);
  }

  // ---- Editor
  const GUARD = (e) => { e.preventDefault(); e.returnValue = ""; };
  function viewEditor(p) {
    const piece = p || { kind: "article", lang: "pck", title: "", body: "", status: "draft" };
    let id = piece.id || null, dirty = false, timer = null, busy = false;
    const locked = piece.status === "pending" || piece.status === "withdrawn";
    const autosaves = piece.status === "draft" || piece.status === "rejected" || !piece.id;
    const title = input({ maxlength: 160, required: true, value: piece.title, disabled: locked });
    const kind = el("select", { disabled: locked }, KINDS.map(([v, t]) => el("option", { value: v, text: t })));
    const lang = el("select", { disabled: locked }, LANGS.map(([v, t]) => el("option", { value: v, text: t })));
    kind.value = piece.kind; lang.value = piece.lang;
    const body = el("textarea", { maxlength: 100000, rows: 12, disabled: locked, "data-editor": "desk", "data-upload": "/write/api/img", "aria-label": "Text" });
    body.value = piece.body || ""; // set before the editor wraps it
    const out = el("p", { class: "meta", role: "status" });
    // A running writing event: one checkbox, on a new piece or a draft.
    const entry = el("input", { type: "checkbox", id: "event-in" });
    const entryRow = el("label", { class: "check", for: "event-in", hidden: true }, entry, el("span", { id: "event-in-t" }));
    let eventId = null;
    if (!locked && piece.status !== "published") call("events").then((r) => {
      const ev = r.ok && r.data.events && r.data.events[0];
      const own = ev && piece.campaignId === ev.id;
      if (!ev && !piece.campaignId) return;
      eventId = ev ? ev.id : piece.campaignId; entry.checked = !!own || (!ev && !!piece.campaignId);
      document.getElementById("event-in-t").textContent = "Enter this in " + (ev ? ev.title : "the event");
      entryRow.hidden = !ev && !own; entry.addEventListener("change", mark);
    });
    const picNote = el("p", { class: "meta", text: "Only add pictures you took, or may share with this piece." });
    const agreeBox = el("div", { class: "agree", hidden: true });

    const mark = () => {
      dirty = true; window.addEventListener("beforeunload", GUARD);
      clearTimeout(timer);
      if (autosaves) timer = setTimeout(() => save(true), 20000);
    };
    const clean = () => { dirty = false; clearTimeout(timer); window.removeEventListener("beforeunload", GUARD); };
    if (!locked) for (const n of [title, kind, lang, body]) { n.addEventListener("input", mark); n.addEventListener("change", mark); }

    async function save(quiet) {
      if (busy || locked) return false;
      if (!title.value.trim() || !body.value.trim()) { if (!quiet) out.textContent = "Add a title and some text first."; return false; }
      busy = true;
      const r = await call("piece/save", { id: id || undefined, kind: kind.value, title: title.value.trim(), body: body.value, lang: lang.value, ...(eventId !== null ? { campaignId: entry.checked ? eventId : null } : {}) });
      busy = false;
      if (!r.ok) { out.textContent = problem(r); return false; }
      id = r.data.id; clean();
      out.textContent = (quiet ? "Saved automatically " : "Saved ") + new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      return true;
    }
    function leave() { if (dirty && !confirm("You have unsaved changes. Leave without saving?")) return; clean(); viewList(); }

    function askAgree() {
      clear(agreeBox);
      const cb = el("input", { type: "checkbox", id: "agree" });
      const go = el("button", { type: "button", class: "primary", text: "Submit for Review", disabled: true });
      cb.addEventListener("change", () => { go.disabled = !cb.checked; });
      go.addEventListener("click", async () => {
        go.disabled = true;
        const r = await call("piece/submit", { id, agree: true });
        if (!r.ok) { go.disabled = false; out.textContent = problem(r); return; }
        clean(); tab = "pending"; say("Sent. A reviewer will read it soon. We will email you."); viewList();
      });
      agreeBox.append(el("h3", { text: "Share Under CC BY 4.0" }),
        el("p", { text: "Once a reviewer approves it, your piece is public on this site and joins the open Paite collection. Anyone may copy, share and reuse it, even in other projects, as long as they credit you. Your name stays on it. You can take it off this site later, but copies people already made under CC BY 4.0 stay allowed." }),
        el("label", { class: "check", for: "agree" }, cb, el("span", { text: "I wrote this, and I agree to share it under CC BY 4.0." })),
        el("div", { class: "actions" }, go, el("button", { type: "button", text: "Cancel", on: { click: () => { agreeBox.hidden = true; } } })));
      agreeBox.hidden = false;
      agreeBox.scrollIntoView({ block: "nearest" });
    }

    const btn = (text, fn, cls) => el("button", { type: "button", class: cls, text, on: { click: fn } });
    const note = piece.status === "rejected" && piece.reviewNote ? el("div", null, el("p", { class: "meta", text: "Note from the Reviewer" }), el("p", { class: "note", text: piece.reviewNote })) : null;
    const info = piece.status === "pending" ? el("p", { class: "meta", text: "This piece is waiting for a reviewer. Withdraw it if you want to change it." })
      : piece.status === "published" ? el("p", { class: "meta", text: "This piece is public. Changes you submit are checked by a reviewer before they show." }) : null;
    const actions = el("div", { class: "actions" },
      locked ? null : btn("Save Draft", () => save(false)),
      locked ? null : btn("Submit for Review", async () => {
        if (!me.verified) { out.textContent = ERR.verify_email; return; }
        if (await save(false)) askAgree();
      }, "primary"),
      piece.status === "pending" || piece.status === "published" ? btn("Withdraw", async () => {
        if (!confirm("Take this piece off the site?")) return;
        const r = await call("piece/withdraw", { id });
        if (!r.ok) { out.textContent = problem(r); return; }
        clean(); say("Withdrawn."); viewList();
      }, "danger") : null,
      id && piece.status === "draft" ? btn("Delete", async () => {
        if (!confirm("Delete this draft for good?")) return;
        const r = await call("piece/delete", { id });
        if (!r.ok) { out.textContent = problem(r); return; }
        clean(); say("Deleted."); viewList();
      }, "danger") : null,
      btn("Close", leave));
    shell(el("section", { class: "card" }, el("h2", { text: piece.id ? "Edit Piece" : "New Piece" }), note, info,
      el("form", { on: { submit: (e) => e.preventDefault() } }, field("Title", title),
        el("div", { class: "bar" }, field("Kind", kind), field("Language", lang)),
        field("Text", body, "Use *bold*, _italic_ and ~strike~ like WhatsApp. The preview shows how it will look."),
        picNote, entryRow, agreeBox, out, actions)));
  }

  // ---- Stats
  async function viewStats(p) {
    const [s, c] = await Promise.all([call("stats?id=" + p.id), call("comments?id=" + p.id)]);
    if (!s.ok) return say(problem(s), true);
    const days = [...(s.data.days || [])].sort((a, b) => (a.day < b.day ? -1 : 1));
    const max = Math.max(1, ...days.map((d) => d.n));
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("class", "chart"); svg.setAttribute("viewBox", "0 0 300 100"); svg.setAttribute("preserveAspectRatio", "none");
    svg.setAttribute("role", "img"); svg.setAttribute("aria-label", "Reads per day, last 30 days");
    const w = 300 / Math.max(days.length, 1);
    days.forEach((d, i) => {
      const h = (d.n / max) * 96;
      const r = document.createElementNS(NS, "rect");
      r.setAttribute("x", String(i * w + 1)); r.setAttribute("width", String(Math.max(w - 2, 1)));
      r.setAttribute("y", String(98 - h)); r.setAttribute("height", String(h));
      const t = document.createElementNS(NS, "title"); t.textContent = d.day + ": " + d.n; r.append(t);
      svg.append(r);
    });
    const base = document.createElementNS(NS, "line");
    base.setAttribute("x1", "0"); base.setAttribute("x2", "300"); base.setAttribute("y1", "99"); base.setAttribute("y2", "99");
    svg.append(base);
    const places = s.data.places || [];
    const comments = el("div");
    const drawComments = (rows) => {
      clear(comments);
      if (!rows.length) comments.append(el("p", { class: "muted", text: "No comments yet." }));
      for (const m of rows) comments.append(el("div", { class: "cm" }, el("p", { class: "meta", text: m.name + " · " + when(m.createdAt) }), el("p", { text: m.body }),
        el("div", { class: "actions" }, el("button", { type: "button", class: "danger", text: "Delete", on: { click: async () => {
          if (!confirm("Delete this comment?")) return;
          const r = await call("comment/delete", { id: m.id });
          if (!r.ok) return say(problem(r), true);
          drawComments(rows.filter((x) => x.id !== m.id));
        } } }))));
    };
    drawComments(c.ok ? (Array.isArray(c.data) ? c.data : c.data.comments || []) : []);
    shell(el("section", { class: "card" },
      el("div", { class: "bar" }, el("h2", { text: "Stats" }), el("button", { type: "button", text: "Back", on: { click: viewList } })),
      el("h3", { text: p.title }), el("p", { class: "big", text: String(s.data.reads || 0) }), el("p", { class: "muted", text: "Total Reads" }),
      svg, el("p", { class: "muted", text: "Reads per day, last 30 days" }),
      el("h3", { text: "Top Places" }),
      places.length ? el("ol", { class: "places" }, places.map((x) => el("li", { text: [x.city, x.region, x.country].filter(Boolean).join(", ") + " (" + x.n + ")" }))) : el("p", { class: "muted", text: "No places yet." }),
      el("h3", { text: "Comments" }), comments));
  }

  // ---- Profile picture: cropped to a 256x256 WebP in the browser, then uploaded as raw bytes.
  function squareWebp(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file), img = new Image();
      img.onload = () => {
        const c = document.createElement("canvas"); c.width = c.height = 256;
        const side = Math.min(img.naturalWidth, img.naturalHeight);
        c.getContext("2d").drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, 256, 256);
        URL.revokeObjectURL(url);
        const go = (q) => c.toBlob((b) => (!b || b.type !== "image/webp" ? reject(new Error("webp")) : b.size > 200 * 1024 && q > 0.3 ? go(q - 0.2) : resolve(b)), "image/webp", q);
        go(0.85);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("image")); };
      img.src = url;
    });
  }
  function pictureBox() {
    const out = el("p", { class: "meta", role: "status" });
    const holder = el("div");
    const draw = () => {
      clear(holder);
      holder.append(me.avatar ? el("img", { src: me.avatar, alt: me.name, width: 96, height: 96, style: "border-radius:50%;object-fit:cover" }) : el("p", { class: "muted", text: "No picture yet." }));
      if (me.avatar) holder.append(el("div", { class: "actions" }, el("button", { type: "button", class: "danger", text: "Remove", on: { click: async () => {
        const r = await call("avatar/delete", {});
        if (!r.ok) { out.textContent = problem(r); return; }
        me.avatar = null; out.textContent = "Picture removed."; draw();
      } } })));
    };
    const file = el("input", { type: "file", accept: "image/jpeg,image/png,image/webp", "aria-label": "Choose Image" });
    file.addEventListener("change", async () => {
      const f = file.files && file.files[0]; file.value = "";
      if (!f) return;
      if (!/^image\/(jpeg|png|webp)$/.test(f.type) || f.size > 5 * 1024 * 1024) { out.textContent = "Choose a JPEG, PNG or WebP image up to 5 MB."; return; }
      let blob;
      try { blob = await squareWebp(f); } catch { out.textContent = "That image could not be read."; return; }
      let r;
      try { const x = await fetch("/write/api/avatar", { method: "POST", headers: { "content-type": "image/webp", "X-Consent": "photo" }, body: blob }); r = { ok: x.ok, status: x.status, data: await x.json().catch(() => ({})) }; } catch { r = { ok: false, status: 0, data: {} }; }
      if (!r.ok) { out.textContent = problem(r); return; }
      me.avatar = r.data.avatar + "?v=" + Date.now(); out.textContent = "Picture saved."; draw();
    });
    draw();
    const ok = el("input", { type: "checkbox" });
    file.disabled = true; ok.addEventListener("change", () => { file.disabled = !ok.checked; });
    return el("div", { class: "field" }, el("h3", { text: "Profile Picture" }), holder, el("label", null, ok, " This photo is of me, or I may share it, and it can be shown on my writer page."), el("label", null, "Choose Image", file), out);
  }

  // ---- Sign-in methods: connect or disconnect Google and Facebook; delete the account
  const PROVIDERS = [["google", "Google"], ["facebook", "Facebook"], ["whatsapp", "WhatsApp"]];
  // WhatsApp has no redirect: show a code to send, then poll until the server has seen it.
  async function connectWhatsapp(row, out) {
    const r = await fetch("/auth/whatsapp/start", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ next: "/write/", connect: true }), credentials: "same-origin" });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.code) { out.textContent = "Could not start. Please try again."; return; }
    row.textContent = "";
    row.append("Code: ", el("strong", { text: d.code }), " ", el("a", { href: d.link, target: "_blank", rel: "noopener", text: "Open WhatsApp" }), " Press send in WhatsApp, then come back here.");
    const until = Date.now() + 10 * 60 * 1000;
    const tick = setInterval(async () => {
      if (Date.now() > until) { clearInterval(tick); out.textContent = "That code has expired."; return; }
      const s = await fetch("/auth/whatsapp/status", { credentials: "same-origin" }).then((x) => x.json()).catch(() => ({}));
      if (s.state === "done") { clearInterval(tick); const m = await call("me"); if (m.ok) me = m.data.writer; viewProfile(); }
      else if (s.state === "expired") { clearInterval(tick); out.textContent = "That code has expired."; }
      else if (s.state === "taken" || s.state === "blocked") { clearInterval(tick); out.textContent = "That WhatsApp number is already connected to another Paite Daily account."; }
    }, 2000);
  }
  function signInBox() {
    const box = el("div", { class: "field" }, el("h3", { text: "Sign-in Methods" }));
    const out = el("p", { class: "meta", role: "status" });
    fetch("/auth/providers").then((r) => r.json()).catch(() => ({})).then((on) => {
      for (const [id, label] of PROVIDERS) {
        const has = (me.identities || []).includes(id);
        if (!has && !on[id]) continue;
        const row = el("p", null, has ? "Connected: " + label + " ✓ " : label + " ");
        if (has) row.append(el("button", { type: "button", text: "Disconnect", on: { click: async () => {
          const r = await call("identity/remove", { provider: id });
          if (!r.ok) { out.textContent = problem(r); return; }
          const m = await call("me"); if (m.ok) me = m.data.writer; viewProfile();
        } } }));
        else if (id === "whatsapp") row.append(el("button", { type: "button", text: "Connect " + label, on: { click: () => connectWhatsapp(row, out) } }));
        else row.append(el("a", { href: "/auth/" + id + "/start?connect=1&next=/write/", text: "Connect " + label }));
        box.append(row);
      }
      box.append(out, el("p", null, el("a", { href: "/account/delete", text: "Delete my account" })));
    });
    return box;
  }

  // The two lesson badges (plan 044, never a ranking).
  function badgeBox() {
    const badges = el("p", { class: "meta" });
    fetch("/api/learn/me", { credentials: "same-origin" }).then((r) => (r.ok ? r.json() : null)).then((d) => {
      const b = d ? [d.badges.contributor && "Contributor", d.badges.reviewer && "Reviewer"].filter(Boolean) : [];
      if (b.length) badges.textContent = "Badges: " + b.join(", ");
    }).catch(() => {});
    return badges;
  }

  // ---- Profile
  function viewProfile() {
    const name = input({ required: true, minlength: 2, maxlength: 60, value: me.name });
    const bio = el("textarea", { "data-editor": "plain", maxlength: 300, rows: 3 });
    bio.value = me.bio || "";
    const hon = el("select", null, ...[["", "None"], ["Pu", "Pu"], ["Pi", "Pi"]].map(([v, t]) => el("option", { value: v, text: t })));
    hon.value = me.honorific || "";
    const out = el("p", { class: "meta", role: "status" });
    shell(el("section", { class: "card" }, el("h2", { text: "Profile" }), el("p", { class: "muted", text: me.email ? "Email: " + me.email : "No email is kept on this account." }), badgeBox(), signInBox(), pictureBox(),
      el("form", { on: { submit: async (e) => {
        e.preventDefault();
        const r = await call("profile", { name: name.value.trim(), bio: bio.value.trim(), honorific: hon.value });
        if (!r.ok) { out.textContent = problem(r); return; }
        me.name = name.value.trim(); me.bio = bio.value.trim(); me.honorific = hon.value || null; out.textContent = "Saved.";
      } } }, field("Name", name), field("Title (optional)", hon, "Pu or Pi, the respectful form used before a name in formal writing."), field("About You (up to 300 characters)", bio), out,
        el("div", { class: "actions" }, el("button", { type: "submit", class: "primary", text: "Save Profile" }), el("button", { type: "button", text: "Back", on: { click: viewList } })))));
  }

  // ---- Start
  async function boot(go) {
    rememberNext();
    const first = () => viewAuth(new URLSearchParams(location.search).get("mode") === "up" ? "up" : "in");
    const m = /^#(verify|reset)=(.+)$/.exec(location.hash);
    if (m && m[1] === "reset") return viewAuth("in", decodeURIComponent(m[2]));
    if (m && m[1] === "verify") {
      const r = await call("verify", { token: decodeURIComponent(m[2]) });
      store(() => history.replaceState(null, "", location.pathname + location.search));
      go = r.ok;
      say(r.ok ? "Your email is confirmed. Thank you." : "This link has expired or was already used. Use the banner to get a new one.", !r.ok);
    }
    const r = await call("me");
    if (!r.ok) { me = null; return first(); }
    me = r.data.writer;
    const n = go ? takeNext() : null;
    if (n) { location.assign(n); return; }
    viewList();
  }
  boot();
})();
