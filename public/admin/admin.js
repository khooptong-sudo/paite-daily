// Admin pages: sign-in (login.html) and the dashboard (index.html). Every write sends X-Admin,
// which the server requires on top of its SameSite=Strict cookie. Nothing from the server is
// inserted as HTML; text goes in with textContent.
(() => {
  const $ = (id) => document.getElementById(id);
  const post = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json", "X-Admin": "1" }, body: JSON.stringify(body || {}) });
  const say = (el, text, ok) => { el.textContent = text; el.classList.toggle("err", !ok); el.classList.toggle("ok", !!ok); };

  // ---------- sign-in page ----------
  if ($("login-form")) {
    const token = (location.hash.match(/^#set=([0-9a-f]{64})$/) || [])[1];
    if (token) { $("signin").hidden = true; $("choose").hidden = false; history.replaceState(null, "", location.pathname); }
    $("login-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const r = await post("/admin/api/login", { email: $("email").value, password: $("password").value });
      if (r.ok) { location.href = "/admin/"; return; }
      say($("login-status"), r.status === 429 ? "Too many tries. Wait a few minutes." : "That email and password do not match an admin.", false);
    });
    $("send-link").addEventListener("click", async () => {
      if (!$("email").value) { say($("login-status"), "Type your email first.", false); return; }
      const r = await post("/admin/api/password/link", { email: $("email").value });
      say($("login-status"), r.status === 429 ? "Too many links asked for. Wait a few minutes." : "If that email belongs to an admin, a link is on its way. Check your inbox.", r.ok);
    });
    $("set-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const r = await post("/admin/api/password/set", { token, password: $("new-password").value });
      if (r.ok) { location.href = "/admin/"; return; }
      const d = await r.json().catch(() => ({}));
      say($("set-status"), d.error === "weak_password" ? "Use at least 8 characters." : "That link has expired or was already used. Ask for a new one.", false);
    });
    return;
  }

  // ---------- dashboard ----------
  let presets = [];
  const when = (ms) => new Date(ms).toLocaleString();
  function showAI(d) {
    presets = d.presets || presets;
    const sel = $("provider");
    if (!sel.options.length) for (const p of presets) { const o = document.createElement("option"); o.value = p.id; o.textContent = p.label; sel.append(o); }
    const st = $("ai-state");
    if (d.source === "dashboard") { st.textContent = `In use: ${d.provider} · ${d.model} · key ending ${d.keyHint} · saved by ${d.updatedBy} on ${when(d.updatedAt)}`; st.className = "adm-state on"; }
    else if (d.source === "env") { st.textContent = `In use: DeepSeek from the server secret (key ending ${d.keyHint}). Saving here takes over from it.`; st.className = "adm-state on"; }
    else { st.textContent = "No AI is set up. The chat answers by word matching only, and new sentences, reviewer notes and Check English are off."; st.className = "adm-state off"; }
    sel.value = d.provider || "deepseek";
    fill(d.source === "dashboard" ? d : null);
  }
  function fill(saved) {
    const p = presets.find((x) => x.id === $("provider").value) || presets[0];
    const custom = p.id === "custom";
    $("base-url").value = saved && saved.provider === p.id ? saved.baseUrl : p.baseUrl;
    $("base-url").readOnly = !custom;
    $("model").value = saved && saved.provider === p.id ? saved.model : p.model;
    $("key").value = "";
  }
  async function loadAdmins() {
    const r = await fetch("/admin/api/admins");
    if (!r.ok) return;
    const ul = $("admins"); ul.textContent = "";
    const { admins } = await r.json();
    if (!admins.length) { const li = document.createElement("li"); li.textContent = "No admins yet. You are the only one with access."; ul.append(li); }
    for (const a of admins) {
      const li = document.createElement("li"), span = document.createElement("span"), small = document.createElement("small"), btn = document.createElement("button");
      span.textContent = a.email; small.textContent = `Added by ${a.added_by} on ${when(a.added_at)}`; span.append(small);
      btn.type = "button"; btn.textContent = "Remove";
      btn.addEventListener("click", async () => { if (!confirm(`Remove ${a.email} as an admin?`)) return; await post("/admin/api/admins/remove", { email: a.email }); loadAdmins(); });
      li.append(span, btn); ul.append(li);
    }
  }
  async function loadErrors() {
    try {
      const r = await fetch("/admin/api/errors");
      if (!r.ok) return;
      const { errors } = await r.json();
      $("errors-card").hidden = false;
      const ul = $("errors");
      if (!errors.length) { const li = document.createElement("li"); li.textContent = "No errors in the last 7 days."; ul.replaceChildren(li); return; }
      ul.replaceChildren(...errors.map((x) => {
        const li = document.createElement("li");
        const t = document.createElement("span"); t.textContent = x.message;
        const m = document.createElement("small"); m.textContent = ` ${x.route} · ${x.count} time(s) · last ${x.last}`;
        li.append(t, m);
        return li;
      }));
    } catch {}
  }
  // ---------- events (owner) ----------
  const IST_MS = 330 * 60000;
  const toLocal = (ms) => new Date(ms + IST_MS).toISOString().slice(0, 16);
  const fromLocal = (v) => new Date(v + ":00+05:30").getTime();
  let evId = null;
  const evForm = (e) => {
    evId = e ? e.id : null;
    $("ev-slug").value = e ? e.slug : ""; $("ev-title").value = e ? e.title : ""; $("ev-kind").value = e ? e.kind : "sentences"; $("ev-intro").value = e ? e.intro : "";
    $("ev-start").value = e ? toLocal(e.starts_at) : ""; $("ev-end").value = e ? toLocal(e.ends_at) : ""; $("ev-goal").value = e ? e.goal : 100;
    $("ev-pack").value = e && e.say_pack ? e.say_pack : ""; $("ev-status").value = e ? e.status : "draft"; $("ev-out").textContent = "";
  };
  async function loadEvents() {
    try {
      const r = await fetch("/admin/api/events");
      if (!r.ok) return;
      const d = await r.json();
      $("events-card").hidden = false;
      $("ev-pack").replaceChildren(...[["", "None"], ...d.packs.map((p) => [p, p])].map(([v, t]) => { const o = document.createElement("option"); o.value = v; o.textContent = t; return o; }));
      $("ev-list").replaceChildren(...d.events.map((e) => {
        const li = document.createElement("li"), b = document.createElement("button");
        b.type = "button"; b.textContent = "Edit"; b.addEventListener("click", () => evForm(e));
        li.append(`${e.title} · /events/${e.slug} · ${e.status} · ${toLocal(e.starts_at).replace("T", " ")} to ${toLocal(e.ends_at).replace("T", " ")} `, b);
        return li;
      }));
    } catch {}
  }
  $("ev-new").addEventListener("click", () => evForm(null));
  $("ev-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!$("ev-start").value || !$("ev-end").value) { say($("ev-out"), "Set the start and end.", false); return; }
    const r = await post("/admin/api/events/save", { id: evId, slug: $("ev-slug").value, title: $("ev-title").value, kind: $("ev-kind").value, intro: $("ev-intro").value, startsAt: fromLocal($("ev-start").value), endsAt: fromLocal($("ev-end").value) + 59999, goal: Number($("ev-goal").value), sayPack: $("ev-pack").value || null, status: $("ev-status").value });
    const d = await r.json().catch(() => ({}));
    if (r.ok) { evId = d.id; say($("ev-out"), "Saved.", true); loadEvents(); } else say($("ev-out"), d.message || "Could not save.", false);
  });
  // ---------- State of Paite (owner) ----------
  async function loadState() {
    try {
      const r = await fetch("/admin/api/state-of-paite");
      if (!r.ok) return;
      const d = await r.json();
      $("state-card").hidden = false;
      const years = d.reports.some((x) => x.year === d.current) ? d.reports : [{ year: d.current, status: "none" }, ...d.reports];
      $("sp-list").replaceChildren(...years.map((x) => {
        const li = document.createElement("li");
        li.append(`${x.year} · ${x.status === "none" ? "not built yet" : x.status}${x.built_at ? " · built " + new Date(x.built_at).toLocaleString() : ""} `);
        const btn = (label, path) => { const b = document.createElement("button"); b.type = "button"; b.textContent = label; b.addEventListener("click", async () => { const res = await post("/admin/api/state-of-paite/" + path, { year: x.year }); const j = await res.json().catch(() => ({})); say($("sp-out"), res.ok ? "Done." : j.message || "Could not do that.", res.ok); loadState(); }); li.append(b, " "); };
        if (x.status !== "published") { btn("Rebuild now", "rebuild"); if (x.status === "draft") btn("Publish", "publish"); } else btn("Unpublish", "unpublish");
        if (x.status !== "none") { const a = document.createElement("a"); a.href = "/state-of-paite/" + x.year; a.textContent = "View"; li.append(a); }
        return li;
      }));
    } catch {}
  }
  async function loadConsents() {
    try {
      const r = await fetch("/admin/api/consents?q=" + encodeURIComponent($("consents-q").value));
      if (!r.ok) return;
      const { consents } = await r.json();
      $("consents-card").hidden = false;
      const ul = $("consents");
      if (!consents.length) { const li = document.createElement("li"); li.textContent = "No records."; ul.replaceChildren(li); return; }
      ul.replaceChildren(...consents.map((x) => {
        const li = document.createElement("li"), t = document.createElement("span"), m = document.createElement("small");
        t.textContent = `${x.kind} ${x.item_id} · ${x.who_name || "no name"} · ${x.licence} · ${x.method} · ${when(x.at)}${x.withdrawn_at ? " · withdrawn " + when(x.withdrawn_at) : ""}`;
        m.textContent = ` ${x.evidence ? "How the author agreed: " + x.evidence + " · " : ""}${x.who || ""}`;
        li.append(t, m);
        return li;
      }));
    } catch {}
  }
  // ---------- registered users (admins) ----------
  let usersNext = null;
  async function loadUsers(more) {
    try {
      const r = await fetch("/admin/api/users" + (more && usersNext ? "?before=" + usersNext : ""));
      if (!r.ok) return;
      const d = await r.json();
      $("users-card").hidden = false;
      $("users-total").textContent = d.total;
      const day = (ms) => new Date(ms).toLocaleDateString();
      const rows = d.users.map((u) => {
        const tr = document.createElement("tr");
        const cells = [u.name, u.email || "—", u.signIn.join(", ") || "—", day(u.joined), u.lastSignIn ? day(u.lastSignIn) : "—"].map((t) => { const td = document.createElement("td"); td.textContent = t; return td; });
        if (u.email && !u.emailVerified) { const s = document.createElement("small"); s.textContent = "unverified"; cells[1].append(s); }
        tr.append(...cells);
        return tr;
      });
      const body = $("users");
      if (more) body.append(...rows); else body.replaceChildren(...rows);
      usersNext = d.next;
      $("users-more").hidden = !d.next;
    } catch {}
  }
  $("users-more").addEventListener("click", () => loadUsers(true));
  // ---------- dataset snapshot (owner): makes a draft release only ----------
  function showProblems(ps) {
    $("snap-problems").replaceChildren(...ps.map((x) => { const li = document.createElement("li"); li.textContent = `${x.file}${x.line ? ":" + x.line : ""} · ${x.kind} · ${x.detail}`; return li; }));
  }
  function showDraft(url) { const a = $("snap-draft"); a.hidden = !url; if (url) a.href = url; }
  async function loadSnapshot() {
    try {
      const r = await fetch("/admin/api/snapshot");
      if (!r.ok) return;
      const d = await r.json();
      $("snap-card").hidden = false;
      $("snap-state").textContent = `Last release: ${d.latest ? d.latest.tag + (d.latest.date ? " on " + d.latest.date.slice(0, 10) : "") : "none"}. Zenodo: ${d.zenodo ? "version " + d.zenodo.version + ", DOI " + d.zenodo.doi : "not reachable now"}.${d.draft ? " Draft waiting: " + d.draft.tag + "." : ""}`;
      showDraft(d.draft && /^https:\/\/github\.com\//.test(d.draft.url) ? d.draft.url : "");
      const ia = $("snap-ia");
      if (!d.latest) ia.textContent = "";
      else if (d.ia && /^https:\/\/archive\.org\//.test(d.ia.url)) { ia.textContent = "Internet Archive: "; const l = document.createElement("a"); l.href = d.ia.url; l.target = "_blank"; l.rel = "noopener"; l.textContent = d.ia.id; ia.append(l); }
      else ia.textContent = "Internet Archive: not there yet.";
    } catch {}
  }
  async function snapRun(btn, path, working) {
    const out = $("snap-out"); btn.disabled = true; out.textContent = working; showProblems([]);
    try {
      const r = await post(path), j = await r.json().catch(() => ({}));
      if (j.problems && j.problems.length) { out.textContent = `${j.problems.length} problem(s). No draft was made.`; showProblems(j.problems); }
      else if (!r.ok) out.textContent = `Failed: ${j.detail || j.error || r.status}`;
      else if (j.draftUrl) { out.textContent = `Draft ${j.tag} is ready. Read it, then press Publish release on GitHub. That sends it to Zenodo and cannot be undone.`; if (/^https:\/\/github\.com\//.test(j.draftUrl)) showDraft(j.draftUrl); }
      else out.textContent = `Checked ${j.files} files: no problems.`;
    } catch { out.textContent = "Failed: network error"; }
    btn.disabled = false;
  }
  $("snap-check").addEventListener("click", (e) => snapRun(e.currentTarget, "/admin/api/snapshot/check", "Checking…"));
  $("snap-prepare").addEventListener("click", (e) => snapRun(e.currentTarget, "/admin/api/snapshot/prepare", "Preparing…").then(loadSnapshot));
  // ---------- archive copies (owner) ----------
  const li = (...kids) => { const x = document.createElement("li"); x.append(...kids); return x; };
  const link = (href, text, dl) => { const x = document.createElement("a"); x.href = href; x.textContent = text; if (dl) x.download = ""; else { x.target = "_blank"; x.rel = "noopener"; } return x; };
  const btn = (text, fn) => { const x = document.createElement("button"); x.type = "button"; x.textContent = text; x.addEventListener("click", fn); return x; };
  const colQ = () => { const c = $("arch-col").value.trim(); return c ? "?collection=" + encodeURIComponent(c) : ""; };
  $("arch-col").value = localStorage.getItem("pd:pdscCollection") || "";
  $("arch-col").addEventListener("change", (e) => { e.currentTarget.value = e.currentTarget.value.trim().toUpperCase(); localStorage.setItem("pd:pdscCollection", e.currentTarget.value); loadArchive(); });
  async function loadArchive() {
    try {
      const r = await fetch("/admin/api/archive" + colQ());
      $("arch-pkg").href = "/admin/api/archive/package" + colQ();
      if (!r.ok) return;
      const d = await r.json();
      $("arch-card").hidden = false;
      $("arch-swh").replaceChildren(...d.swh.map((s) => li(`${s.repo.replace("https://github.com/", "")}: ${s.lastArchived ? "last archived " + s.lastArchived.slice(0, 10) : s.status ? "requested, " + s.status : "not asked yet"} · `, link(s.browse, "Software Heritage"))));
      $("arch-oral").textContent = `${d.eligible.length} recording(s) ready to deposit, ${d.deposited} already deposited. Only recordings whose speaker agreed to the words naming PARADISEC are listed.`;
      $("arch-pkg").hidden = !d.eligible.length;
      $("arch-items").replaceChildren(...d.eligible.map((x) => li(`${x.item} · ${x.title} · ${x.choice} · `, ...x.files.map((f) => link("/admin/api/archive/audio/" + f.path + colQ(), f.name, true)), " ", btn("Mark as deposited", async () => {
        const item = prompt("The archive's item id for " + x.item, x.item);
        if (!item) return;
        const r2 = await post("/admin/api/archive/deposit", { id: x.id, item });
        if (!r2.ok) alert("Could not mark it: " + ((await r2.json().catch(() => ({}))).error || r2.status));
        loadArchive();
      }))));
      $("arch-takedowns").replaceChildren(...(d.takedowns.length ? d.takedowns.map((t) => li(`Tell PARADISEC to remove ${t.item || "recording " + t.id} (withdrawn ${when(t.neededAt)}) `, btn("Done", async () => { await post("/admin/api/archive/takedown", { id: t.id }); loadArchive(); }))) : [li("None.")]));
    } catch {}
  }
  $("arch-wf").addEventListener("click", async (e) => {
    const b = e.currentTarget, out = $("arch-wf-out"); b.disabled = true; out.textContent = "Working…";
    try {
      const j = await (await post("/admin/api/archive/workflow")).json();
      if (j.ok) { out.textContent = "Done. The workflow file is in the dataset repo."; $("arch-wf-manual").hidden = true; }
      else { out.textContent = "GitHub refused it."; $("arch-wf-yaml").value = j.yaml; if (/^https:\/\/github\.com\//.test(j.url)) $("arch-wf-link").href = j.url; $("arch-wf-manual").hidden = false; }
    } catch { out.textContent = "Failed: network error"; }
    b.disabled = false;
  });
  $("arch-wf-copy").addEventListener("click", () => { $("arch-wf-yaml").select(); navigator.clipboard && navigator.clipboard.writeText($("arch-wf-yaml").value); });
  $("consents-form").addEventListener("submit", (e) => { e.preventDefault(); loadConsents(); });
  (async () => {
    const me = await fetch("/admin/api/me");
    if (me.status === 401) { location.href = "/admin/login"; return; }
    const m = await me.json();
    $("who").textContent = `${m.email}${m.superuser ? " · owner" : " · admin"}`;
    $("dash").hidden = false;
    showAI(await (await fetch("/admin/api/ai")).json());
    loadUsers(false);
    if (m.superuser) { $("admins-card").hidden = false; loadAdmins(); $("export-card").hidden = false; loadErrors(); loadConsents(); loadSnapshot(); loadArchive(); loadEvents(); loadState(); }
  })();
  $("export-run").addEventListener("click", async (e) => {
    const btn = e.currentTarget, out = $("export-out");
    btn.disabled = true; out.textContent = "Exporting…";
    try {
      const r = await post("/admin/api/export/collections");
      const j = await r.json().catch(() => ({}));
      if (!r.ok) out.textContent = `Failed: ${j.detail || j.error || r.status}`;
      else if (j.unchanged) out.textContent = "Nothing changed: the dataset is already up to date.";
      else out.textContent = "Done. " + j.files.map((f) => `${f.path} (${f.items})${f.written ? " updated" : ""}`).join(" · ");
    } catch { out.textContent = "Failed: network error"; }
    btn.disabled = false;
  });
  $("provider").addEventListener("change", () => fill(null));
  $("ai-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const r = await post("/admin/api/ai", { provider: $("provider").value, baseUrl: $("base-url").value, model: $("model").value, key: $("key").value });
    const d = await r.json().catch(() => ({}));
    if (r.ok) { showAI(d); say($("ai-status"), "Saved. Test it to be sure the key works.", true); }
    else say($("ai-status"), d.message || { bad_model: "That model name has characters it cannot have.", bad_key: "That does not look like an API key.", bad_provider: "Pick a provider." }[d.error] || "Could not save.", false);
  });
  $("test").addEventListener("click", async () => {
    say($("ai-status"), "Testing…", true);
    const d = await (await post("/admin/api/ai/test")).json();
    say($("ai-status"), d.ok ? `Working: ${d.provider} · ${d.model} answered in ${d.ms} ms.` : d.error, d.ok);
  });
  $("clear").addEventListener("click", async () => {
    if (!confirm("Remove the saved key? The site falls back to the server secret if there is one, otherwise AI features stop.")) return;
    showAI(await (await post("/admin/api/ai/clear")).json());
    say($("ai-status"), "Removed.", true);
  });
  $("add-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const r = await post("/admin/api/admins/add", { email: $("add-email").value });
    const d = await r.json().catch(() => ({}));
    if (r.ok) { $("add-email").value = ""; say($("add-status"), "Added. They have an email with a link to choose a password.", true); loadAdmins(); }
    else say($("add-status"), { bad_email: "That is not an email address.", already_owner: "That is the owner's email." }[d.error] || "Could not add.", false);
  });
  $("sign-out").addEventListener("click", async () => { await post("/admin/api/logout"); location.href = "/admin/login"; });
})();
