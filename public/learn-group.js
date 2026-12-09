// Learning groups (/learn/group and /learn/group/<id>). Every string goes in through textContent only.
(() => {
  const root = document.getElementById("groups");
  if (!root) return;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const btn = (text, cls, fn) => { const b = el("button", "ln-b" + (cls ? " " + cls : ""), text); b.type = "button"; b.addEventListener("click", fn); return b; };
  const api = (path, body) => fetch(path, body === undefined ? { credentials: "same-origin" } : { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const here = location.pathname + location.search;
  const idMatch = /^\/learn\/group\/(\d+)$/.exec(location.pathname);
  const field = (label, type, value) => { const w = el("label", "gp-f", label); const i = el("input"); i.type = type; if (value != null) i.value = value; if (type === "text") { i.autocomplete = "off"; i.autocapitalize = "characters"; i.spellcheck = false; } w.append(i); return [w, i]; };
  const sub = (text, cls) => { const b = el("button", "ln-b" + (cls ? " " + cls : ""), text); b.type = "submit"; return b; };
  const form = (fn, ...kids) => { const f = el("form"); f.addEventListener("submit", (e) => { e.preventDefault(); fn(); }); f.append(...kids); return f; };
  const msg = () => { const p = el("p", "ln-fb"); p.setAttribute("role", "status"); return p; };
  const show = (...nodes) => { root.textContent = ""; root.append(...nodes); };
  const signedOut = () => {
    const a = el("a", "ln-b ln-go", "Sign in"); a.href = "/signin?next=" + encodeURIComponent(here);
    show(el("h2", "", "Learn with friends"), el("p", "", "A group is a few people learning Paite together. You share one goal for the month, such as 100 lessons. Nobody is ranked and nobody sees anyone else's score."), el("p", "", "Sign in to start or join a group."), a);
  };
  const bar = (g) => {
    const pct = Math.min(100, Math.round((g.lessons / g.goal) * 100));
    const b = el("div", "gp-bar"); b.setAttribute("role", "progressbar"); b.setAttribute("aria-valuemin", "0"); b.setAttribute("aria-valuemax", String(g.goal)); b.setAttribute("aria-valuenow", String(Math.min(g.lessons, g.goal)));
    const s = el("span"); s.style.width = pct + "%"; b.append(s);
    return b;
  };
  const progress = (g) => [bar(g), el("p", "", g.lessons >= g.goal ? "Goal reached this month. Well done, everyone." : `${g.lessons} of ${g.goal} lessons this month`)];

  const boardCard = (g) => {
    const row = (label, d) => { const p = el("p", "gp-row"); p.append(el("b", "", label)); [["Verified sentences", d.sentences], ["Recordings", d.recordings], ["Words", d.words]].forEach(([k, v]) => { const s = el("span"); s.append(el("strong", "", String(v)), " " + k); p.append(s); }); return p; };
    const link = (text, href) => { const a = el("a", "", text); a.href = href; return a; };
    const links = el("p", "gp-links"); links.append(link("Add a sentence", "/"), link("Record", "/record/"), link("Propose a word", "/new-words"));
    const c = el("section", "gp-board"); c.setAttribute("aria-label", "What we gave to Paite");
    c.append(el("h3", "", "What we gave to Paite"), row("This month", g.board.month), row("All time", g.board.all), el("p", "ln-quiet", "Counted for the whole group. Every sentence is checked by a Paite speaker."), links);
    return c;
  };

  const list = async () => {
    const r = await api("/api/groups");
    if (r.status === 401) return signedOut();
    const { groups } = await r.json();
    const params = new URLSearchParams(location.search);
    const cards = groups.length ? groups.map((g) => {
      const a = el("a", "gp-card"); a.href = "/learn/group/" + g.id;
      a.append(el("b", "", g.name), el("small", "", `${g.closed ? "Closed. " : ""}${g.memberCount} ${g.memberCount === 1 ? "person" : "people"} · ${g.lessons} of ${g.goal} lessons this month`));
      return a;
    }) : [el("p", "", "You are not in a group yet.")];
    const jm = msg(), [jw, ji] = field("Group code", "text", params.get("code") || "");
    const doJoin = async () => {
      const x = await api("/api/groups/join", { code: ji.value });
      const d = await x.json().catch(() => ({}));
      if (x.ok) location.href = "/learn/group/" + d.id; else jm.textContent = d.message || "We could not join. Please try again.";
    };
    const cm = msg(), [nw, ni] = field("Group name", "text"), [gw, gi] = field("Lessons to reach together each month", "number", "100");
    ni.autocapitalize = "words"; gi.min = "1"; gi.max = "100000"; gi.inputMode = "numeric";
    const doMake = async () => {
      const x = await api("/api/groups", { name: ni.value, goal: Number(gi.value) });
      const d = await x.json().catch(() => ({}));
      if (x.ok) location.href = "/learn/group/" + d.id; else cm.textContent = d.message || "We could not start the group. Please try again.";
    };
    show(el("h2", "", "Your groups"), ...cards, el("h3", "", "Join a group"), el("p", "ln-quiet", "Ask the person who started the group for its code."), form(doJoin, jw, sub("Join", "ln-go"), jm), el("h3", "", "Start a group"), form(doMake, nw, gw, sub("Start a group", "ln-go"), cm));
  };

  const one = async (id) => {
    const r = await api("/api/groups/" + id);
    if (r.status === 401) return signedOut();
    if (!r.ok) { const a = el("a", "ln-b", "Back to your groups"); a.href = "/learn/group"; return show(el("h2", "", "Group not found"), el("p", "", "You are not in this group, or it has closed."), a); }
    const g = await r.json();
    const fb = msg();
    const act = async (path, body, after) => { const x = await api("/api/groups/" + id + path, body || {}); const d = await x.json().catch(() => ({})); if (x.ok) after(d); else fb.textContent = d.message || "That did not work. Please try again."; };
    const nodes = [el("h2", "", g.name), el("p", "gp-meta", `Started by ${g.leader} · ${g.memberCount} ${g.memberCount === 1 ? "person" : "people"}${g.closed ? " · Closed" : ""}`), ...progress(g), el("p", "", `${g.contributions} ${g.contributions === 1 ? "contribution" : "contributions"} checked this month`)];
    nodes.push(boardCard(g));
    if (g.closed) nodes.push(el("p", "ln-quiet", "This group is closed. You can read it until the end of the month."));
    else {
      const code = el("p", "gp-code", g.code); code.setAttribute("aria-label", "Group code " + g.code.split("").join(" "));
      const link = location.origin + "/learn/group?code=" + g.code;
      const copy = btn("Copy invite link", "", async () => { try { await navigator.clipboard.writeText(link); copy.textContent = "Link copied"; } catch (e) { copy.textContent = link; } });
      nodes.push(el("h3", "", "Invite someone"), code, copy);
    }
    if (g.isLeader && !g.closed) {
      const [nw, ni] = field("Group name", "text", g.name), [gw, gi] = field("Monthly goal (lessons)", "number", String(g.goal));
      ni.autocapitalize = "words"; gi.min = "1"; gi.max = "100000"; gi.inputMode = "numeric";
      const members = el("ul", "gp-m");
      g.members.forEach((m) => {
        const li = el("li"); li.append(el("span", "", m.name));
        const rm = el("button", "", "Remove"); rm.type = "button"; rm.setAttribute("aria-label", "Remove " + m.name);
        rm.addEventListener("click", () => { if (confirm("Remove " + m.name + " from the group?")) act("/remove", { writerId: m.id }, () => one(id)); });
        if (!m.leader) li.append(rm);
        members.append(li);
      });
      const pub = el("input"); pub.type = "checkbox"; pub.checked = g.wall.public;
      const pw = el("label", "gp-f", " Show our group on the public wall"); pw.prepend(pub);
      const [lw, li] = field("A short line about the group (optional, up to 80 letters)", "text", g.wall.line); li.maxLength = 80; li.autocapitalize = "sentences";
      const ks = el("select"); [["family", "Family"], ["school", "School or class"], ["church", "Church or fellowship"], ["clan", "Clan"], ["other", "Other"]].forEach(([v, t]) => { const o = el("option", "", t); o.value = v; ks.append(o); }); ks.value = g.wall.kind;
      const kw = el("label", "gp-f", "What kind of group is this?"); kw.append(ks);
      nodes.push(el("h3", "", "Leader"), form(() => act("", { name: ni.value, goal: Number(gi.value) }, () => one(id)), nw, gw, sub("Save", "ln-go")),
        el("h3", "", "Public wall"), el("p", "ln-quiet", "The wall shows the group name, your line, how many people and the group's totals. No member names."), form(() => act("/wall", { public: pub.checked, line: li.value, kind: ks.value }, () => { fb.textContent = "Saved."; }), pw, kw, lw, sub("Save", "ln-go")),
        btn("Make a new code", "", () => { if (confirm("The old code will stop working. Make a new one?")) act("/code", {}, () => one(id)); }),
        el("h3", "", "Members"), members,
        btn("Close this group", "", () => { if (confirm("Close this group? Members can read it until the end of the month.")) act("/close", {}, () => one(id)); }));
    } else if (!g.isLeader) {
      nodes.push(btn("Leave this group", "", () => { if (confirm("Leave this group?")) act("/leave", {}, () => { location.href = "/learn/group"; }); }));
    }
    const back = el("a", "ln-b", "All groups"); back.href = "/learn/group";
    show(...nodes, fb, back);
  };

  (idMatch ? one(idMatch[1]) : list()).catch(() => show(el("p", "", "We could not load your groups. Please check your connection and try again.")));
})();
