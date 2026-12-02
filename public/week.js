// Your Work, on the front page: this week in a line, your record in tiles, your latest sentences with what
// a reviewer did to them, and the invitation to keep it all in an account. Also (as the card's Share chip)
// a 1080 x 1920 week card. Hidden until there is something to show. All text goes in with textContent.
(() => {
  const card = document.getElementById("yourwork");
  if (!card) return;
  const $ = (id) => document.getElementById(id);
  const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  let w = null, me = null, mine = null;
  const ywShow = () => {
    const has = !$("week-line").hidden || !$("yw-stats").hidden || !$("yw-latest").hidden;
    card.hidden = !has;
    $("yw-share").hidden = !window.ywWeek;
    $("yw-acct").hidden = !has || !$("yw-acct").childNodes.length;
  };
  const line = () => `${w.sent} sent · ${w.verified} verified · ${w.words} words` + (w.rank ? ` · #${w.rank} this week` : "");
  const showWeek = () => {
    const el = $("week-line");
    el.textContent = w && w.sent > 0 ? "This week: " + line() : ""; el.hidden = !el.textContent;
    ywShow();
  };
  const TAG = { waiting: "Waiting", accepted: "Accepted", corrected: "Corrected", not_used: "Not used" };
  const tile = (n, label) => { const t = mk("div", "yw-tile"); t.append(mk("b", "", String(n)), mk("span", "", label)); return t; };
  const showStats = () => {
    if (!me || !mine) return;
    const t = mine.totals, box = $("yw-stats");
    box.textContent = "";
    box.append(tile(me.total, "Sentences sent"), tile(t.accepted, "Accepted"), tile(t.corrected, "Corrected by a reviewer"), tile(t.waiting, "Waiting for review"),
      tile(me.words + me.meanings + me.links, "Words & meanings"), tile(me.recordings, "Recordings"));
    box.hidden = !(me.total + me.words + me.meanings + me.links + me.recordings);
    const s = $("yw-streak");
    s.textContent = me.streak >= 2 ? `${me.streak} days in a row` : ""; s.hidden = !s.textContent;
    const list = $("yw-list"), more = $("yw-more");
    list.textContent = "";
    mine.items.forEach((it, i) => {
      const li = mk("li", "yw-item"); li.dataset.i = i;
      const head = mk("div", "yw-head");
      head.append(mk("span", "yw-tag yw-" + it.state, TAG[it.state] || ""));
      li.append(head, mk("div", "yw-en", it.english || ""), mk("div", "yw-you", it.yours || ""));
      if (it.state === "corrected" && it.corrected) li.append(mk("div", "yw-rev", "Reviewer: " + it.corrected));
      if (it.note) li.append(mk("div", "yw-note", it.note));
      if (i >= 8) li.hidden = true;
      list.append(li);
    });
    $("yw-latest").hidden = !mine.items.length;
    more.hidden = mine.items.length <= 8;
    if (!more.hidden) {
      let open = false;
      const label = () => { more.textContent = open ? "Show fewer" : `Show all (${mine.items.length})`; };
      label();
      more.onclick = () => { open = !open; list.querySelectorAll("li").forEach((li, i) => { li.hidden = i >= 8 && !open; }); label(); };
    }
    ywShow();
  };
  // Account: signed out -> invitation; signed in -> this phone is saved to the account.
  async function account() {
    const box = $("yw-acct");
    try {
      const r = await fetch("/write/api/me", { credentials: "same-origin" });
      box.textContent = "";
      if (r.status === 401) {
        const p = mk("p", "", "Keep your record on any phone — create a free account. Your sentences, words and recordings stay with you if you change or reset your phone.");
        const a = (href, text, cls) => { const e = mk("a", cls, text); e.href = href; return e; };
        const row = mk("div", "yw-acct-btns");
        row.append(a("/write/?mode=up&next=/%23yourwork", "Create account", "btn"), a("/write/?next=/%23yourwork", "Sign in", "yw-signin"));
        box.append(p, row); ywShow(); return;
      }
      if (!r.ok) return;
      const name = (await r.json()).writer.name;
      let local = null;
      try { local = JSON.parse(localStorage.getItem("pd:phone")); } catch {}
      const p = await window.paiteApi("/write/api/phone", { method: "POST", body: JSON.stringify({ phoneId: local }) });
      if (!p.ok) return;
      const home = (await p.json()).phoneId;
      // A fresh phone signing in: adopt the account's own phone id, once, so the record follows the account.
      if (home && home !== local && me && me.total === 0 && !sessionStorage.getItem("pd:adopted")) {
        try { sessionStorage.setItem("pd:adopted", "1"); localStorage.setItem("pd:phone", JSON.stringify(home)); location.reload(); return; } catch {}
      }
      box.append(mk("p", "", `Saved to your account (${name})`)); ywShow();
    } catch {}
  }
  const get = async (path) => { const r = await window.paiteApi(path); return r.ok ? r.json() : null; };
  let tries = 0;
  const ready = () => window.paiteApi ? load() : ++tries < 30 && setTimeout(ready, 300);
  async function load() {
    try {
      w = await get("/api/week");
      if (w && w.sent > 0) window.ywWeek = w;
      showWeek();
      [me, mine] = await Promise.all([get("/api/me"), get("/api/mine")]);
      showStats();
      account();
    } catch {}
  }
  ready();
  window.ywWeekShare = () => share().catch(() => {});
  async function share() {
    await document.fonts.ready;
    const c = document.createElement("canvas"); c.width = 1080; c.height = 1920;
    const g = c.getContext("2d"), css = getComputedStyle(document.documentElement);
    const display = css.getPropertyValue("--display"), body = css.getPropertyValue("--body");
    // The site's own colours: near-black at the top deepening into blue, white type.
    const sky = g.createLinearGradient(0, 0, 0, 1920);
    sky.addColorStop(0, "#020617"); sky.addColorStop(0.3, "#0a2a8a"); sky.addColorStop(0.75, "#0b4bff"); sky.addColorStop(1, "#5b8cff");
    g.fillStyle = sky; g.fillRect(0, 0, 1080, 1920);
    g.textAlign = "center"; g.fillStyle = "#c9d6ff"; g.font = `700 40px ${body}`;
    g.fillText("PAITE DAILY · MY WEEK", 540, 300);
    const rows = [["sent", w.sent], ["verified", w.verified], ["words", w.words]];
    if (w.rank) rows.push(["this week", "#" + w.rank]);
    rows.forEach(([label, n], i) => {
      const y = 620 + i * 280;
      g.fillStyle = "#fff"; g.font = `400 190px ${display}`; g.fillText(String(n), 540, y);
      g.fillStyle = "#c9d6ff"; g.font = `700 50px ${body}`; g.fillText(label.toUpperCase(), 540, y + 70);
    });
    ["#d71920", "#f6ff00", "#00a651", "#000"].forEach((col, i) => { g.fillStyle = col; g.fillRect(190 + i * 175, 1590, 175, 20); });
    g.fillStyle = "#fff"; g.font = `400 80px ${display}`; g.fillText("Paite Daily", 540, 1720);
    g.fillStyle = "#dfe7ff"; g.font = `40px ${body}`; g.fillText("paite.lamkalabs.com", 540, 1790);
    const blob = await new Promise((r) => c.toBlob(r, "image/png"));
    const file = new File([blob], "paite-daily-week.png", { type: "image/png" });
    if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file], text: `My week on Paite Daily: ${line()}. https://paite.lamkalabs.com/?via=share` });
    else { const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = file.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }
    if (window.pdTrack) window.pdTrack("share");
  }
})();
