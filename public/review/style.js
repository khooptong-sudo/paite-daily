// Reviewer page for Laigelhdan (plans/060): list every rule, edit one, approve / withdraw / restore.
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const post = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const API = "/review/api/style";
const say = (t) => { $("status").textContent = t; };
let rules = [];

async function send(path, body) {
  try {
    const r = await post(path, body), j = await r.json().catch(() => ({}));
    if (r.ok) { say("Saved."); await load(); return j; }
    say(j.message || "Could not save. Try again.");
  } catch { say("Could not save. Try again."); }
  return null;
}

function field(form, name, label, value, opts = {}) {
  const l = el("label", "", label), i = el(opts.area ? "textarea" : "input");
  if (opts.area) i.rows = opts.rows || 3; else i.type = "text";
  i.value = value || ""; i.name = name; if (opts.lang) i.lang = opts.lang; if (opts.ph) i.placeholder = opts.ph;
  l.append(i); form.append(l); return i;
}

function openForm(r) {
  const box = $("edit"); box.hidden = false; box.textContent = "";
  const f = el("form", "oh"); f.autocomplete = "off";
  f.append(el("h2", "", r ? "Edit rule" : "New rule"));
  const title = field(f, "title", "Title (Paite)", r?.title, { lang: "pck" });
  const titleEn = field(f, "title_en", "Title in English", r?.title_en);
  const body = field(f, "body", "The lesson, exactly as the author wrote it (*bold*, _italic_, blank line = new paragraph)", r?.body, { area: true, rows: 10, lang: "pck" });
  const summary = field(f, "summary_en", "Summary in English", r?.summary_en, { area: true });
  const author = field(f, "author", "Author", r?.author);
  const source = field(f, "source", "Source", r?.source, { ph: "LAIGELHDAN (GRAMMAR) WhatsApp group" });
  const date = field(f, "source_date", "Date shared (YYYY-MM-DD)", r?.source_date);
  const cl = el("label", "", "Author's consent"), consent = el("select");
  for (const c of ["pending", "given", "refused"]) { const o = el("option", "", c); o.value = c; consent.append(o); }
  consent.value = r?.consent || "pending"; cl.append(consent); f.append(cl);
  const cnote = field(f, "consent_note", "How consent was given (needed to approve)", r?.consent_note);
  const ord = field(f, "ord", "Order (smaller first)", String(r?.ord ?? 0));
  const notes = field(f, "notes", "Reviewers' notes (never public)", r?.notes, { area: true, rows: 2 });
  f.append(el("h3", "", "Examples"));
  const rows = el("div"); rows.style.cssText = "display:grid;gap:6px";
  const addRow = (e = {}) => {
    const row = el("div", "ex");
    for (const [k, ph] of [["right", "Right"], ["wrong", "Not right"], ["note", "Note"]]) { const i = el("input"); i.type = "text"; i.dataset.k = k; i.placeholder = ph; i.value = e[k] || ""; i.setAttribute("aria-label", ph); if (k !== "note") i.lang = "pck"; row.append(i); }
    const x = el("button", "", "Remove"); x.type = "button"; x.onclick = () => row.remove(); row.append(x); rows.append(row);
  };
  (r?.examples || []).forEach(addRow); if (!r?.examples?.length) addRow();
  const add = el("button", "", "Add row"); add.type = "button"; add.onclick = () => addRow();
  f.append(rows, add);
  const bar = el("div", "row3"), btn = (label, cls, fn) => { const b = el("button", cls, label); b.type = "button"; b.onclick = fn; bar.append(b); return b; };
  const values = () => ({
    title: title.value, title_en: titleEn.value, body: body.value, summary_en: summary.value, author: author.value, source: source.value, source_date: date.value,
    consent: consent.value, consent_note: cnote.value, ord: Number(ord.value) || 0, notes: notes.value,
    examples: [...rows.children].map((row) => Object.fromEntries([...row.querySelectorAll("input")].map((i) => [i.dataset.k, i.value]))).filter((e) => e.right.trim()),
  });
  const save = async () => { const j = r ? await send(`${API}/${r.id}`, values()) : await send(API, values()); if (j) box.hidden = true; return j; };
  btn("Save", "primary", save);
  if (r) {
    const act = (a) => async () => { if (await save()) await send(`${API}/${r.id}/${a}`, a === "withdraw" ? { reason: prompt("Why is it withdrawn? (optional)") || "" } : {}); };
    if (r.status === "draft") btn("Approve", "primary", act("approve"));
    if (r.status === "approved") btn("Withdraw", "", act("withdraw"));
    if (r.status === "withdrawn") btn("Restore", "", act("restore"));
  }
  btn("Close", "", () => { box.hidden = true; });
  f.append(bar); box.append(f); f.scrollIntoView();
}

async function load() {
  let r;
  try { r = await fetch(API); } catch { say("Could not load."); return; }
  if (r.status === 401) { location.replace("/review/login"); return; }
  if (!r.ok) { say("Sign in as a reviewer to see this."); return; }
  rules = (await r.json()).rules;
  const list = $("list"); list.textContent = "";
  if (!rules.length) list.append(el("p", "meta", "No rules yet."));
  for (const x of rules) {
    const c = el("section", "oh"), t = el("p", "", x.title); t.lang = "pck";
    const chips = el("p"); chips.append(el("span", "chip", x.status), el("span", "chip", "consent: " + x.consent));
    const b = el("button", "", "Open"); b.type = "button"; b.onclick = () => openForm(x);
    const ask = el("button", "", "Ask an Elder"); ask.type = "button";
    ask.onclick = async () => {
      const text = prompt("Question for the Elders (5 to 300 letters):", (x.notes || "").split("\n").find((l) => l.trim()) || "");
      if (text && text.trim()) { const j = await send(`${API}/${x.id}/ask`, { text: text.trim() }); if (j) say("Question sent to the Elders."); }
    };
    c.append(t, chips, el("p", "meta", `${x.author}${x.source_date ? " · " + x.source_date : ""}`), b, ask); list.append(c);
  }
}
$("new").onclick = () => openForm(null);
load();
