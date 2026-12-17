(() => {
  const $ = (id) => document.getElementById(id);
  let card = null, isOwner = false, undoId = null, lastUndo = null;
  // A refresh always opens at the top: no restored scroll position, and the first card does not scroll itself into view.
  try { history.scrollRestoration = "manual"; } catch {}
  let firstCard = true;

  const status = (m, ok = false) => { $("status").textContent = m; $("status").className = "status " + (ok ? "ok" : m ? "err" : ""); };
  const post = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  async function me() {
    try {
      const r = await fetch("/review/api/me");
      if (r.status === 401) { location.replace("/review/login"); return false; }
      if (r.status === 403) { $("english").textContent = "You are not a reviewer. Ask the owner to add your email."; return false; }
      if (!r.ok) { $("english").textContent = "Sign-in needed. Reload the page."; return false; }
      const m = await r.json();
      // Sign out lives in the reviewers' bar (nav.js).
      $("who").replaceChildren(m.name); isOwner = m.owner === true;
      if (m.lastReviewId) lastUndo = m.lastReviewId;
      return true;
    } catch { $("english").textContent = "Sign-in needed. Reload the page."; return false; }
  }

  function hideUndo() { undoId = null; $("undo").hidden = true; }
  function showUndo(id) { undoId = id; $("undo").hidden = false; }

  // Differences: when there are several answers, a word that is not in every answer is
  // marked, so the reviewer sees at a glance where the answers part ways.
  const wordsOf = (t) => (t.toLowerCase().match(/\p{L}[\p{L}'’]*/gu) || []);
  function marked(text, common) {
    const p = document.createElement("p");
    for (const part of text.split(/(\p{L}[\p{L}'’]*)/u)) {
      if (common && /^\p{L}/u.test(part) && !common.has(part.toLowerCase())) { const m = document.createElement("mark"); m.className = "diff"; m.textContent = part; p.append(m); }
      else p.append(part);
    }
    return p;
  }

  // Swipe on a phone: right accepts this answer, left rejects this answer only. The box
  // follows the finger; let go before the threshold and it slides back. Scrolling wins
  // when the finger moves more up or down than sideways.
  const touch = matchMedia("(pointer: coarse)").matches;
  function swipeable(box, onRight, onLeft) {
    let x0 = 0, y0 = 0, dx = 0, live = false, dead = false;
    box.addEventListener("touchstart", (e) => {
      if (busy || e.touches.length > 1 || e.target.closest("textarea, input, button, select, label")) { dead = true; return; }
      dead = live = false; dx = 0; x0 = e.touches[0].clientX; y0 = e.touches[0].clientY;
    }, { passive: true });
    box.addEventListener("touchmove", (e) => {
      if (dead) return;
      const mx = e.touches[0].clientX - x0, my = e.touches[0].clientY - y0;
      if (!live) { if (Math.abs(my) > 10 && Math.abs(my) > Math.abs(mx)) { dead = true; return; } if (Math.abs(mx) < 10) return; live = true; }
      dx = mx; box.style.transition = "none"; box.style.transform = `translateX(${dx}px) rotate(${dx / 40}deg)`;
      box.classList.toggle("go-yes", dx > box.offsetWidth * .3); box.classList.toggle("go-no", dx < -box.offsetWidth * .3);
    }, { passive: true });
    box.addEventListener("touchend", () => {
      if (dead || !live) return;
      const far = Math.abs(dx) > box.offsetWidth * .3;
      box.style.transition = "transform .2s"; box.style.transform = far ? `translateX(${Math.sign(dx) * 120}%)` : "";
      box.classList.remove("go-yes", "go-no");
      if (far) (dx > 0 ? onRight : onLeft)();
      live = false;
    });
  }

  // The rulebook at review time: a word in an answer that reviewers have corrected before
  // shows what it became and how often, with a tap to make the same change in the edit box.
  let rules = new Map();
  async function loadRules() {
    try {
      const r = await fetch("/review/api/rules");
      if (!r.ok) return;
      for (const x of (await r.json()).rules) { if (!rules.has(x.from)) rules.set(x.from, []); rules.get(x.from).push(x); }
    } catch {}
  }
  // Laigelhdan (approved writing rules): a reviewer who changed the Paite may tag the correction with the rule it follows.
  let styleRules = [];
  async function loadStyle() {
    try {
      const r = await fetch("/review/api/style");
      if (r.ok) styleRules = (await r.json()).rules.filter((x) => x.status === "approved");
    } catch {}
  }
  const swapWord = (text, from, to) => text.replace(new RegExp(`(^|[^\\p{L}'’])(${from.replace(/'/g, "['’]")})(?=$|[^\\p{L}'’])`, "giu"),
    (_, pre, w) => pre + (w[0] !== w[0].toLowerCase() ? to[0].toUpperCase() + to.slice(1) : to));
  // House style (owner, 26 Oct): ending a sentence with uh, uhi, ahi or hi is an older way
  // of writing that is dying out. The hint offers to drop that last word, punctuation kept.
  const OLD_END = /(\s+)(uh|uhi|ahi|hi)([.?!]*)\s*$/i;
  function ruleHints(text, edit) {
    const seen = new Set(), wrap = document.createElement("div"); wrap.className = "rulehints";
    const end = text.match(OLD_END);
    if (end) {
      const row = document.createElement("div"); row.className = "meta rulehint";
      const t = document.createElement("span"); t.textContent = `Ends with "${end[2]}": an older style that is dying out.`;
      const drop = document.createElement("button"); drop.type = "button"; drop.className = "share-chip"; drop.textContent = `Drop "${end[2]}"`;
      drop.addEventListener("click", () => { edit.value = edit.value.replace(OLD_END, "$3"); edit.focus(); });
      row.append(t, drop); wrap.append(row);
    }
    for (const w of wordsOf(text)) {
      const w2 = w.replace(/’/g, "'");
      if (seen.has(w2) || !rules.has(w2)) continue;
      seen.add(w2);
      for (const x of rules.get(w2)) {
        const row = document.createElement("div"); row.className = "meta rulehint";
        const t = document.createElement("span"); t.textContent = `Reviewers changed ${x.from} to ${x.to} ${x.count === 1 ? "once" : x.count + " times"}.`;
        const use = document.createElement("button"); use.type = "button"; use.className = "share-chip"; use.textContent = `Use ${x.to}`;
        use.addEventListener("click", () => { edit.value = swapWord(edit.value, x.from, x.to); edit.focus(); });
        row.append(t, use); wrap.append(row);
      }
    }
    return wrap.childNodes.length ? wrap : null;
  }

  function render() {
    const rev = card.sentence.direction === "pai2en";
    $("dir").textContent = rev ? "Paite to English: translate into English" : "English";
    $("english").textContent = rev ? card.sentence.paite_prompt : card.sentence.english;
    $("orig").hidden = !rev; $("orig").textContent = rev ? "Original English (round trip): " + card.sentence.english : "";
    $("register").parentElement.hidden = rev;
    const multi = card.answers.length > 1;
    const hint = document.createElement("p"); hint.className = "meta"; hint.hidden = !multi;
    hint.textContent = "Press Accept this on the best answer. Tick any other correct answers to keep them as variants. Save keeps every answer as a variant when none is the exact answer. Reject removes one answer only; Reject all closes the whole sentence.";
    const sets = card.answers.map((a) => new Set(wordsOf(a.paite)));
    const common = multi ? new Set([...sets[0]].filter((w) => sets.every((s) => s.has(w)))) : null;
    const swipeHint = document.createElement("p"); swipeHint.className = "meta swipe-hint"; swipeHint.hidden = !touch;
    swipeHint.textContent = multi ? "Swipe an answer right to accept it, left to reject that answer only. Marked words differ between the answers." : "Swipe the answer right to accept it, left to reject it.";
    const editors = new Map();
    $("answers").replaceChildren(hint, swipeHint, ...card.answers.map((a) => {
      const box = document.createElement("div");
      box.className = "answer"; box.tabIndex = -1;
      const p = marked(a.paite, common);
      const meta = document.createElement("div"); meta.className = "meta";
      meta.textContent = `${a.register}${a.contributor_name ? " · " + a.contributor_name : ""}`;
      box.append(p, meta);
      if (a.explanation) { const ex = document.createElement("div"); ex.className = "meta"; ex.textContent = a.explanation; box.append(ex); }
      if (a.ai_note) { const ai = document.createElement("div"); ai.className = "ai"; ai.textContent = "AI note (advisory)" + (a.ai_flag ? " [" + (rev && a.ai_flag === "english" ? "not_english" : a.ai_flag) + "]" : "") + ": " + a.ai_note; box.append(ai); }
      const edit = document.createElement("textarea"); edit.dataset.editor = "plain"; edit.value = a.paite;
      const hints = rev ? null : ruleHints(a.paite, edit); edit.maxLength = 300; edit.setAttribute("aria-label", "Edit before accepting: " + a.paite); edit.dataset.lang = rev ? "en" : "pai";
      editors.set(a.id, { edit, was: a.paite });
      const rule = document.createElement("label"); rule.className = "meta"; rule.hidden = true;
      const sel = document.createElement("select"); sel.setAttribute("aria-label", "Writing rule (optional)");
      sel.append(new Option("None", ""), ...styleRules.map((x) => new Option(x.title, x.id)));
      rule.append("Writing rule ", sel);
      edit.addEventListener("input", () => { rule.hidden = !styleRules.length || edit.value.trim() === a.paite; });
      const also = document.createElement("label"); also.hidden = !multi;
      const cb = document.createElement("input"); cb.type = "checkbox"; cb.dataset.answerId = a.id; cb.setAttribute("aria-label", "Also correct (keep as variant): " + a.paite);
      cb.addEventListener("change", () => box.classList.toggle("variant", cb.checked));
      also.append(cb, " Also correct (keep as variant)");
      const accept = document.createElement("button"); accept.className = "primary"; accept.textContent = "✓ Accept this"; accept.setAttribute("aria-label", "Accept this: " + a.paite); accept.setAttribute("aria-keyshortcuts", "A");
      const hintKey = document.createElement("span"); hintKey.className = "kbd"; hintKey.setAttribute("aria-hidden", "true"); hintKey.textContent = "A"; accept.append(hintKey);
      accept.addEventListener("click", () => send({
        decision: "accept", answerId: a.id,
        finalPaite: edit.value.trim() === a.paite ? undefined : edit.value,
        style_rule_id: edit.value.trim() !== a.paite && sel.value ? Number(sel.value) : undefined,
        alsoCorrect: [...document.querySelectorAll("[data-answer-id]:checked")].map((c) => Number(c.dataset.answerId)).filter((id) => id !== a.id),
        // A ticked variant is kept with the reviewer's corrected text, not the original.
        variantEdits: Object.fromEntries([...document.querySelectorAll("[data-answer-id]:checked")].map((c) => Number(c.dataset.answerId)).filter((id) => id !== a.id)
          .map((id) => [id, editors.get(id)]).filter(([, e]) => e && e.edit.value.trim() && e.edit.value.trim() !== e.was).map(([id, e]) => [id, e.edit.value])),
      }));
      const reject = document.createElement("button"); reject.type = "button"; reject.textContent = "✕ Reject"; reject.setAttribute("aria-label", "Reject this answer only: " + a.paite);
      reject.addEventListener("click", () => send({ decision: "reject", answerIds: [a.id] }, "Answer rejected. The rest stay open."));
      const row = document.createElement("div"); row.className = "row3"; row.append(accept, reject);
      box.append(edit);
      if (hints) box.append(hints);
      box.append(rule, also, row);
      if (touch) swipeable(box, () => accept.click(), () => reject.click());
      box._accept = accept; box._reject = reject; box._edit = edit; box._also = cb;
      return box;
    }));
    $("answers").querySelectorAll("textarea[data-lang]").forEach((t) => window.pdLang && window.pdLang(t, t.dataset.lang));
    const first = $("answers").querySelector(".answer");
    if (first) focusBox(first, !firstCard); else $("english").focus({ preventScroll: true });
    firstCard = false;
  }


  // Every queue at a glance: how many wait and how long the oldest has waited.
  function since(t) {
    const days = Math.floor((Date.now() - new Date(t.replace(" ", "T") + "Z")) / 864e5);
    return days < 1 ? "today" : days === 1 ? "1 day ago" : days + " days ago";
  }
  async function dashboard() {
    try {
      const r = await fetch("/review/api/dashboard");
      if (!r.ok) return;
      const d = await r.json();
      for (const k of ["sentences", "words", "pauUpa", "recordings"]) {
        const t = $("dash-" + k), q = d[k];
        t.querySelector(".n").textContent = q.waiting;
        t.querySelector(".old").textContent = q.waiting && q.oldest ? "oldest: " + since(q.oldest) : "nothing waiting";
        t.classList.toggle("zero", !q.waiting);
      }
      // Your own submissions are not in these counts: another reviewer checks them.
      const own = $("dash-own"), n = d.own || 0;
      own.hidden = !n;
      own.textContent = n
        ? (n === 1 ? "1 of your own submissions is" : n + " of your own submissions are")
          + " waiting for another reviewer. Nobody checks their own work here. If no one has after 14 days, it comes back to you."
        : "";
    } catch {}
    document.querySelector("#dash .tiles").classList.remove("skel");
  }

  // Keyboard: J and K (or the arrows, or 1 to 9) move between answers, and every key
  // acts on the answer that has focus.
  const boxes = () => [...document.querySelectorAll("#answers .answer")];
  function focusBox(box, scroll = true) {
    boxes().forEach((b) => b.classList.toggle("on", b === box));
    box.focus({ preventScroll: true }); if (scroll) box.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
  const current = (e) => (e.target.closest && e.target.closest(".answer")) || document.querySelector(".answer.on") || boxes()[0];
  function step(by, e) { const all = boxes(), i = all.indexOf(current(e)); if (all.length) focusBox(all[Math.max(0, Math.min(all.length - 1, i + by))]); }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && e.target.matches && e.target.matches("textarea") && e.target.closest(".answer")) { e.preventDefault(); focusBox(e.target.closest(".answer")); return; }
    if (e.repeat) return;
    if (e.ctrlKey || e.metaKey || e.altKey || e.target.isContentEditable || (e.target.matches && e.target.matches("textarea, select, input:not([type=checkbox])"))) return;
    const k = e.key.toLowerCase();
    if (k === "?") $("help").hidden = !$("help").hidden;
    else if (k === "a" || (k === "enter" && e.target.classList && e.target.classList.contains("answer"))) { const box = current(e); if (box) box._accept.click(); else return; }
    else if (k === "x") { const box = current(e); if (box) box._reject.click(); }
    else if (k === "e") { const box = current(e); if (box) { box._edit.focus(); box._edit.select(); } }
    else if (k === "v") { const box = current(e); if (box && !box._also.parentElement.hidden) box._also.click(); }
    else if (k === "j" || k === "arrowdown") step(1, e);
    else if (k === "k" || k === "arrowup") step(-1, e);
    else if (/^[1-9]$/.test(k)) { const b = boxes()[Number(k) - 1]; if (b) focusBox(b); }
    else if (k === "s") $("save").click();
    else if (k === "n") $("skip").click();
    else if (k === "r") $("reject").click();
    else if (k === "u") { if (!$("undo").hidden) $("undo").click(); }
    else return;
    e.preventDefault();
  });

  async function next(keepStatus = false) {
    dashboard();
    $("english").textContent = "Loading…";
    try {
      const r = await fetch("/review/api/next");
      if (expired(r)) { card = null; status(EXPIRED); $("english").textContent = EXPIRED; $("answers").replaceChildren(); return; }
      if (r.status === 204) { card = null; if (!keepStatus) { status(""); hideUndo(); } $("english").textContent = "Nothing to review right now. 🎉"; $("answers").replaceChildren(); return; }
      if (!r.ok) { card = null; status(""); hideUndo(); $("english").textContent = "Could not load. Reload the page."; $("answers").replaceChildren(); return; }
      card = await r.json();
      $("note").value = ""; $("register").value = "";
      render();
      if (!keepStatus) { status(""); hideUndo(); }
    } catch { card = null; status(""); hideUndo(); $("english").textContent = "Could not load. Reload the page."; }
  }

  const EXPIRED = "Sign-in expired. Reload the page.";
  const expired = (r) => r.status === 401 || r.status === 403 || r.type === "opaqueredirect" || (r.redirected && !new URL(r.url).pathname.startsWith("/review/api/"));
  let busy = false;
  async function send(extra, done = "Saved.") {
    if (!card || busy) return;
    busy = true;
    try {
      const r = await post("/review/api/decide", {
        sentenceId: card.sentence.id, answerIds: card.answers.map((a) => a.id),
        register: $("register").value || undefined, note: $("note").value || undefined, ...extra,
      });
      if (expired(r)) { status(EXPIRED); return; }
      const j = await r.json().catch(() => ({}));
      if (r.ok) { hideUndo(); status(done, true); if (j.reviewId) showUndo(j.reviewId); await next(true); return; }
      // The server says what happened in "error"; a failed save leaves the previous Undo where it was.
      if (j.error === "bad_answer") status("Part of this card was already decided by someone else. Loading the next.");
      else if (j.error === "own_submission") status("This is your own submission. Another reviewer will check it. Loading the next.");
      else if (j.error === "lock_lost" || r.status === 409) status("Your lock ran out or someone else took this one. Loading the next.");
      else { status("Could not save. Try again."); return; }
      await next(true);
    } catch { status("No connection. Try again."); }
    finally { busy = false; }
  }

  $("undo").addEventListener("click", async () => {
    if (busy || undoId === null) return;
    busy = true;
    try {
      const r = await post("/review/api/undo", { reviewId: undoId });
      const j = r.ok ? {} : await r.json().catch(() => ({}));
      if (r.ok) { hideUndo(); status("Undone.", true); await next(true); }
      else if (j.reason === "not_yours") status("You can undo only your own review.");
      else if (j.reason === "exported") status("Already published; cannot undo.");
      else if (j.reason === "not_latest") status("A newer review exists; cannot undo.");
      else status(expired(r) ? EXPIRED : "Cannot undo.");
    } catch { status(EXPIRED); }
    finally { busy = false; }
  });
  $("save").addEventListener("click", () => send({ decision: "variant" }, "Saved as variants. The sentence stays open."));
  // Pass on this sentence: it stays in the queue for someone else, and this
  // reviewer is not offered it again for a couple of hours.
  $("skip").addEventListener("click", async () => {
    if (!card || busy) return;
    busy = true;
    try {
      const r = await post("/review/api/skip", { sentenceId: card.sentence.id });
      if (expired(r)) { status(EXPIRED); return; }
      if (!r.ok && r.status !== 404) { status("Could not skip. Try again."); return; }
      status("Skipped. It waits for another reviewer.", true);
      await next(true);
    } catch { status(EXPIRED); }
    finally { busy = false; }
  });
  $("reject").addEventListener("click", () => send({ decision: "reject" }, "All answers rejected."));
  $("retire").addEventListener("click", () => send({ decision: "retire" }, "Sentence retired."));

  async function health() {
    try {
      const r = await fetch("/review/api/health");
      if (!r.ok) return;
      const { failing } = await r.json();
      if (!failing.length) return;
      const b = document.createElement("div");
      b.setAttribute("role", "alert");
      b.className = "alert";
      failing.forEach((f) => { const p = document.createElement("p"); p.textContent = `Background job failing: ${f.job} (last tried ${f.lastAt})${f.detail ? `: ${f.detail}` : ""}`; b.append(p); });
      document.body.prepend(b);
    } catch {}
  }

  // Word list: every entry, grouped by letter. A reviewer can correct a wrong meaning or hide a word.
  let wordLetter = null; // the letter open in the word list, kept across a save
  async function words() {
    try {
      const r = await fetch("/review/api/glossary");
      if (!r.ok) return;
      const { entries } = await r.json();
      const groups = new Map();
      for (const e of entries) {
        const l = (e.paite || "#").charAt(0).toUpperCase();
        const k = /\p{L}/u.test(l) ? l : "#";
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(e);
      }
      const row = (e) => {
        const li = document.createElement("li"); li.className = "answer";
        const t = document.createElement("p"); t.textContent = e.paite + " = " + e.english;
        const m = document.createElement("div"); m.className = "meta";
        m.textContent = [e.note, e.example ? e.example.paite + " / " + e.example.english : null, e.by ? "by " + e.by : "from a note",
          e.edited_at ? "edited by " + (e.edited_by || "a reviewer") + " on " + e.edited_at : null, e.hidden ? "hidden from the public list" : null].filter(Boolean).join(" · ");
        const form = document.createElement("div"); form.className = "edit"; form.hidden = true;
        const field = (label, value, max) => {
          const wrap = document.createElement("label"); wrap.textContent = label;
          const input = document.createElement("input"); input.dataset.editor = "plain"; input.value = value ?? ""; input.maxLength = max;
          wrap.append(input); return [wrap, input];
        };
        const [lp, ip] = field("Paite", e.paite, 60);
        const [le, ie] = field("English meaning", e.english, 120);
        const [ln, inote] = field("Note (optional)", e.note ?? "", 200);
        const save = document.createElement("button"); save.type = "button"; save.className = "primary"; save.textContent = "Save correction";
        const cancel = document.createElement("button"); cancel.type = "button"; cancel.textContent = "Cancel";
        const row3 = document.createElement("div"); row3.className = "row3"; row3.append(save, cancel);
        form.append(lp, le, ln, row3);
        const edit = document.createElement("button"); edit.type = "button"; edit.textContent = "Edit"; edit.setAttribute("aria-label", "Edit word: " + e.paite);
        edit.addEventListener("click", () => { form.hidden = !form.hidden; if (!form.hidden) ip.focus(); });
        cancel.addEventListener("click", () => { form.hidden = true; ip.value = e.paite; ie.value = e.english; inote.value = e.note ?? ""; });
        save.addEventListener("click", async () => {
          save.disabled = true;
          let x;
          try { x = await post("/review/api/glossary/edit", { id: e.id, paite: ip.value, english: ie.value, note: inote.value }); }
          catch { save.disabled = false; status("No connection. Try again."); return; }
          save.disabled = false;
          if (x.ok) { status("Correction saved.", true); words(); }
          else if (x.status === 409) status("That word and meaning are already in the list.");
          else if (x.status === 400) status("A word and an English meaning are both needed.");
          else status("Could not save the correction.");
        });
        const vis = document.createElement("button"); vis.type = "button"; vis.textContent = e.hidden ? "Show" : "Hide";
        vis.setAttribute("aria-label", (e.hidden ? "Show word: " : "Hide word: ") + e.paite);
        vis.addEventListener("click", async () => {
          vis.disabled = true;
          let x;
          try { x = await post("/review/api/glossary/hide", { id: e.id, hidden: !e.hidden }); }
          catch { vis.disabled = false; status("No connection. Try again."); return; }
          vis.disabled = false;
          if (x.ok) { status(e.hidden ? "Word is back in the list." : "Word hidden.", true); words(); }
          else status("Could not change that word.");
        });
        const row3b = document.createElement("div"); row3b.className = "row3"; row3b.append(edit, vis);
        li.append(t, m, row3b, form);
        return li;
      };
      // The letters sit in two rows; tapping one opens just that letter, tapping it again closes it.
      const strip = document.createElement("div"); strip.className = "wstrip";
      strip.style.setProperty("--cols", Math.max(1, Math.ceil(groups.size / 2)));
      const body = document.createElement("div"); body.className = "wbody";
      const draw = () => {
        [...strip.children].forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.k === wordLetter)));
        const es = wordLetter ? groups.get(wordLetter) : null;
        if (!es) { body.replaceChildren(); return; }
        const h = document.createElement("p"); h.className = "wh"; h.textContent = wordLetter + " · " + es.length + (es.length === 1 ? " word" : " words");
        const ul = document.createElement("ul"); ul.append(...es.map(row));
        body.replaceChildren(h, ul);
      };
      for (const [k, es] of groups) {
        const b = document.createElement("button"); b.type = "button"; b.dataset.k = k;
        b.setAttribute("aria-label", k + ", " + es.length + (es.length === 1 ? " word" : " words"));
        const l = document.createElement("b"); l.textContent = k;
        const c = document.createElement("small"); c.textContent = es.length;
        b.append(l, c);
        b.addEventListener("click", () => { wordLetter = wordLetter === k ? null : k; draw(); });
        strip.append(b);
      }
      draw();
      $("words").replaceChildren(strip, body);
    } catch {}
  }

  // New words: pending contributor submissions, oldest first.
  async function newWords() {
    dashboard();
    try {
      const r = await fetch("/review/api/words/pending");
      if (!r.ok) return;
      const { words } = await r.json();
      const decide = (w, li, decision, label, extra) => {
        const b = document.createElement("button"); b.type = "button"; b.textContent = label; b.setAttribute("aria-label", label + " word: " + w.paite);
        b.addEventListener("click", async () => {
          const bs = li.querySelectorAll("button"); bs.forEach((x) => (x.disabled = true));
          const again = (m) => { bs.forEach((y) => (y.disabled = false)); status(m); };
          const body = extra ? extra() : {};
          if (decision === "approve" && "english" in body && !String(body.english).trim()) { again("Give the English meaning first."); return; }
          let x;
          try { x = await post("/review/api/words/decide", { id: w.id, decision, ...body }); } catch { again("No connection. Try again."); return; }
          if (x.ok) li.remove();
          else if (x.status === 409) { status("Someone else already decided this one."); li.remove(); }
          else again(expired(x) ? "Sign-in expired. Reload the page." : "Could not save. Try again.");
        });
        return b;
      };
      $("newwords").replaceChildren(...words.map((w) => {
        const li = document.createElement("li"); li.className = "answer";
        const t = document.createElement("p"); t.textContent = w.paite + " = " + w.english;
        const m = document.createElement("div"); m.className = "meta"; m.textContent = [w.source === "meaning" ? "meaning of a listed word" : null, w.note, w.name && "by " + w.name].filter(Boolean).join(" · ");
        const ip = document.createElement("input"); ip.dataset.editor = "plain"; ip.maxLength = 60; ip.value = w.paite; ip.placeholder = "Paite";
        const ie = document.createElement("input"); ie.dataset.editor = "plain"; ie.maxLength = 120; ie.value = w.english; ie.placeholder = "English meaning";
        const inn = document.createElement("input"); inn.maxLength = 200; inn.value = w.note ?? ""; inn.placeholder = "Note (optional)";
        const row = document.createElement("div"); row.className = "row3"; row.append(ip, ie, inn);
        const bar = document.createElement("div"); bar.className = "row3";
        bar.append(decide(w, li, "approve", "Approve", () => ({ paite: ip.value, english: ie.value, note: inn.value || undefined })),
          decide(w, li, "reject", "Reject"));
        li.append(t, m, row, bar);
        return li;
      }));
    } catch {}
  }

  // Searched, not found: dictionary searches with no word, most searched first. "Done" takes one off the list.
  async function misses() {
    try {
      const r = await fetch("/review/api/dictionary/misses");
      if (!r.ok) return;
      const { misses: ms } = await r.json();
      $("misses-n").textContent = ms.length ? String(ms.length) : "";
      $("misses").replaceChildren(...ms.map((m) => {
        const li = document.createElement("li"); li.className = "answer"; li.style.cssText = "display:flex;align-items:center;gap:10px;flex-wrap:wrap";
        const a = document.createElement("a"); a.href = "/dictionary?q=" + encodeURIComponent(m.shown); a.target = "_blank"; a.rel = "noopener"; a.textContent = m.shown; a.style.fontWeight = "600";
        const meta = document.createElement("span"); meta.className = "meta"; meta.style.flex = "1";
        meta.textContent = (m.count === 1 ? "1 search" : m.count + " searches") + " · last " + new Date(m.last_at).toISOString().slice(0, 10);
        // Add it here: Paite and English go straight into the community word list.
        const ip = document.createElement("input"); ip.maxLength = 60; ip.placeholder = "Paite"; ip.dataset.editor = "plain";
        const ie = document.createElement("input"); ie.maxLength = 120; ie.placeholder = "English";
        if (/^[a-z\s]+$/i.test(m.shown) && m.shown.split(" ").length < 4) ie.value = m.shown; else ip.value = m.shown;
        const addB = document.createElement("button"); addB.type = "button"; addB.textContent = "Add to word list";
        const row = document.createElement("div"); row.className = "row3"; row.style.width = "100%"; row.append(ip, ie, addB);
        addB.addEventListener("click", async () => {
          if (!ip.value.trim() || !ie.value.trim()) { status("Write the word in both Paite and English."); return; }
          addB.disabled = true;
          let x; try { x = await post("/review/api/dictionary/misses/add", { q: m.shown, paite: ip.value, english: ie.value }); } catch { addB.disabled = false; status("No connection. Try again."); return; }
          if (x.ok) { li.remove(); const n = $("misses").children.length; $("misses-n").textContent = n ? String(n) : ""; status("Added to the word list."); }
          else { addB.disabled = false; status(expired(x) ? "Sign-in expired. Reload the page." : "Could not save. Try again."); }
        });
        const b = document.createElement("button"); b.type = "button"; b.textContent = "Done"; b.setAttribute("aria-label", "Done: " + m.shown);
        b.addEventListener("click", async () => {
          b.disabled = true;
          let x; try { x = await post("/review/api/dictionary/misses/done", { q: m.q }); } catch { b.disabled = false; status("No connection. Try again."); return; }
          if (x.ok || x.status === 404) { li.remove(); const n = $("misses").children.length; $("misses-n").textContent = n ? String(n) : ""; }
          else { b.disabled = false; status(expired(x) ? "Sign-in expired. Reload the page." : "Could not save. Try again."); }
        });
        li.append(a, meta, b, row);
        return li;
      }));
    } catch {}
  }

  // Dictionary corrections people suggested on word pages: edit if needed, then apply or dismiss.
  const mk = (tag, props, ...kids) => { const n = document.createElement(tag); Object.assign(n, props || {}); n.append(...kids.filter((k) => k != null)); return n; };
  async function dictFixes() {
    try {
      const r = await fetch("/review/api/dictionary/fixes");
      if (!r.ok) return;
      const { fixes } = await r.json();
      $("dictfixes-n").textContent = fixes.length ? String(fixes.length) : "";
      $("dictfixes").replaceChildren(...fixes.map((f) => {
        const li = mk("li", { className: "answer" });
        const ta = mk("textarea", { rows: Math.min(10, f.suggestion.split("\n").length + 1), value: f.suggestion });
        ta.style.width = "100%";
        const decide = (apply) => async () => {
          li.querySelectorAll("button").forEach((x) => (x.disabled = true));
          let x; try { x = await post("/review/api/dictionary/fixes/decide", { id: f.id, apply, senses: ta.value }); } catch { li.querySelectorAll("button").forEach((y) => (y.disabled = false)); status("No connection. Try again."); return; }
          if (x.ok || x.status === 404) { li.remove(); const n = $("dictfixes").children.length; $("dictfixes-n").textContent = n ? String(n) : ""; if (x.ok && apply) status("Applied. The word page shows it within a minute."); }
          else { li.querySelectorAll("button").forEach((y) => (y.disabled = false)); status(x.status === 400 ? "Write at least one meaning, one per line." : expired(x) ? "Sign-in expired. Reload the page." : "Could not save. Try again."); }
        };
        li.append(
          mk("p", {}, mk("a", { href: "/dictionary/" + encodeURIComponent(f.slug), target: "_blank", rel: "noopener", textContent: f.head, style: "font-weight:600" }), " ", mk("span", { className: "meta", textContent: [f.lang === "pck" ? "Paite" : "English", f.name && "from " + f.name].filter(Boolean).join(" · ") })),
          mk("div", { className: "meta", textContent: "Now: " + f.current.split("\n").join(" · ") }),
          f.note ? mk("div", { className: "meta", textContent: "Note: " + f.note }) : null,
          ta,
          mk("div", { className: "row3" }, mk("button", { type: "button", textContent: "Apply", onclick: decide(true) }), mk("button", { type: "button", textContent: "Dismiss", onclick: decide(false) })),
        );
        return li;
      }));
    } catch {}
  }

  // Tidy the dictionary: one run-together entry at a time, or any entry opened by its headword.
  let tidyAt = -1;
  async function dictTidy(load) {
    const box = $("dicttidy");
    const find = mk("input", { placeholder: "Open an entry by its headword (Paite or English)", maxLength: 80 });
    const open = mk("button", { type: "button", textContent: "Open" });
    const findRow = mk("div", { className: "row3" }, find, open);
    const editor = mk("div", { style: "display:grid;gap:8px" });
    const show = (e, messy) => {
      if (!e) { editor.replaceChildren(mk("p", { className: "meta", textContent: messy ? "No more entries to tidy. Thank you." : "No entry with that headword." })); return; }
      const head = mk("input", { value: e.head, maxLength: 120 });
      const ta = mk("textarea", { rows: Math.min(12, e.senses.split("\n").length + 2), value: e.senses }); ta.style.width = "100%";
      const save = (hidden) => async () => {
        editor.querySelectorAll("button").forEach((x) => (x.disabled = true));
        let x; try { x = await post("/review/api/dictionary/edit", { key: e.key, head: head.value, senses: ta.value, hidden }); } catch { status("No connection. Try again."); editor.querySelectorAll("button").forEach((y) => (y.disabled = false)); return; }
        if (x.ok) { status(hidden ? "Hidden from the dictionary." : "Saved. The word page shows it within a minute."); if (messy) next(); else editor.replaceChildren(); }
        else { status(x.status === 400 ? "Write at least one meaning, one per line." : expired(x) ? "Sign-in expired. Reload the page." : "Could not save. Try again."); editor.querySelectorAll("button").forEach((y) => (y.disabled = false)); }
      };
      editor.replaceChildren(
        mk("p", {}, mk("a", { href: "/dictionary/" + encodeURIComponent(e.slug), target: "_blank", rel: "noopener", textContent: "See the word page" }), " ", mk("span", { className: "meta", textContent: (e.lang === "pck" ? "Paite headword" : "English headword") + (e.edited ? " · edited before" : "") })),
        mk("label", { className: "meta", textContent: "Headword" }), head,
        mk("label", { className: "meta", textContent: "Meanings, one per line" }), ta,
        mk("div", { className: "row3" }, mk("button", { type: "button", textContent: "Save", onclick: save(false) }), messy ? mk("button", { type: "button", textContent: "Skip", onclick: () => next() }) : null, mk("button", { type: "button", textContent: "Hide this entry", onclick: () => { if (confirm("Hide this entry from the dictionary? It can be shown again by saving it.")) save(true)(); } })),
      );
    };
    const next = async () => {
      try {
        const r = await fetch("/review/api/dictionary/messy?after=" + tidyAt);
        if (!r.ok) return;
        const d = await r.json();
        $("dicttidy-n").textContent = d.total ? String(d.total) : "";
        tidyAt = d.at;
        show(d.entry, true);
      } catch {}
    };
    open.addEventListener("click", async () => {
      if (!find.value.trim()) return;
      const r = await fetch("/review/api/dictionary/entry?head=" + encodeURIComponent(find.value.trim())).catch(() => null);
      show(r && r.ok ? await r.json() : null, false);
    });
    find.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); open.click(); } });
    box.replaceChildren(findRow, editor);
    if (load) next();
  }

  // Same and Opposite: pending word links, oldest first. The reviewer may correct the contributor's word.
  async function newLinks() {
    try {
      const r = await fetch("/review/api/links/pending");
      if (!r.ok) return;
      const { links } = await r.json();
      const decide = (w, li, decision, label, extra) => {
        const b = document.createElement("button"); b.type = "button"; b.textContent = label; b.setAttribute("aria-label", label + " link: " + w.paite + " and " + w.other);
        b.addEventListener("click", async () => {
          const bs = li.querySelectorAll("button"); bs.forEach((x) => (x.disabled = true));
          const again = (m) => { bs.forEach((y) => (y.disabled = false)); status(m); };
          const body = extra ? extra() : {};
          let x;
          try { x = await post("/review/api/links/decide", { id: w.id, decision, ...body }); } catch { again("No connection. Try again."); return; }
          if (x.ok) li.remove();
          else if (x.status === 409) { status("Someone else already decided this one."); li.remove(); }
          else again(expired(x) ? "Sign-in expired. Reload the page." : "Could not save. Try again.");
        });
        return b;
      };
      $("newlinks").replaceChildren(...links.map((w) => {
        const li = document.createElement("li"); li.className = "answer";
        const t = document.createElement("p"); t.textContent = w.paite + " \u2014 " + (w.kind === "same" ? "same meaning" : "opposite") + " \u2014 " + w.other;
        const m = document.createElement("div"); m.className = "meta"; m.textContent = w.name ? "by " + w.name : "";
        const io = document.createElement("input"); io.dataset.editor = "plain"; io.maxLength = 60; io.value = w.other; io.placeholder = "Paite word";
        const row = document.createElement("div"); row.className = "row3"; row.append(io);
        const bar = document.createElement("div"); bar.className = "row3";
        bar.append(decide(w, li, "approve", "Approve", () => ({ other: io.value })), decide(w, li, "reject", "Reject"));
        li.append(t, m, row, bar);
        return li;
      }));
    } catch {}
  }


  // Same and Opposite, after approval: correct or remove a checked pair (each change is logged).
  async function checkedLinks() {
    const box = $("checkedlinks");
    if (!box) return;
    try {
      const r = await fetch("/review/api/links/approved");
      if (!r.ok) return;
      const { links } = await r.json();
      const count = $("checkedlinks-n");
      if (count) count.textContent = links.length ? String(links.length) : "";
      const mk = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };
      box.replaceChildren(...links.map((w) => {
        const li = mk("li", "answer");
        const view = () => {
          li.replaceChildren();
          li.append(mk("p", null, w.paite + " — " + (w.kind === "same" ? "same meaning" : "opposite") + " — " + w.other),
            mk("div", "meta", [w.name ? "Added by " + w.name : "", w.reviewed_by ? "Checked by " + w.reviewed_by : ""].filter(Boolean).join(" · ")));
          const bar = mk("div", "row3");
          const edit = mk("button", null, "Edit"); edit.type = "button";
          const del = mk("button", null, "Remove"); del.type = "button";
          edit.addEventListener("click", form);
          del.addEventListener("click", async () => {
            if (!confirm("Remove this pair? “" + w.paite + "” and “" + w.other + "” will no longer show as checked.")) return;
            del.disabled = true;
            let x; try { x = await post("/review/api/links/remove", { id: w.id }); } catch { del.disabled = false; status("No connection. Try again."); return; }
            if (x.ok) { li.remove(); status("Pair removed.", true); sharedGroups(); } else { del.disabled = false; status(expired(x) ? "Sign-in expired. Reload the page." : "Could not remove. Try again."); }
          });
          bar.append(edit, del);
          li.append(bar);
        };
        const form = () => {
          li.replaceChildren();
          const a = mk("input"); a.dataset.editor = "plain"; a.maxLength = 60; a.value = w.paite; a.setAttribute("aria-label", "First Paite word");
          const k = mk("select"); k.setAttribute("aria-label", "How they relate");
          for (const [v, t] of [["same", "Same meaning"], ["opposite", "Opposite"]]) { const o = mk("option", null, t); o.value = v; k.append(o); }
          k.value = w.kind;
          const c = mk("input"); c.dataset.editor = "plain"; c.maxLength = 60; c.value = w.other; c.setAttribute("aria-label", "Second Paite word");
          const save = mk("button", "primary", "Save"); save.type = "button";
          const cancel = mk("button", null, "Cancel"); cancel.type = "button";
          cancel.addEventListener("click", view);
          save.addEventListener("click", async () => {
            save.disabled = true;
            const body = { id: w.id, paite: a.value.trim(), other: c.value.trim(), kind: k.value };
            let x; try { x = await post("/review/api/links/edit", body); } catch { save.disabled = false; status("No connection. Try again."); return; }
            if (x.ok) { Object.assign(w, { paite: body.paite, other: body.other, kind: body.kind }); view(); status("Pair saved.", true); sharedGroups(); return; }
            save.disabled = false;
            const j = await x.json().catch(() => ({}));
            status(x.status === 409 ? (j.message || "That pair is already checked.") : x.status === 400 ? "Write two different Paite words." : expired(x) ? "Sign-in expired. Reload the page." : "Could not save. Try again.");
          });
          const row = mk("div", "row3"); row.append(a, k, c);
          const bar = mk("div", "row3"); bar.append(save, cancel);
          li.append(row, bar);
          a.focus();
        };
        view();
        return li;
      }));
    } catch {}
  }

  // Words the list gives the same English meaning, not checked as pairs yet: confirm the ones that
  // truly mean the same (they become checked pairs), or set the group aside.
  async function sharedGroups() {
    const box = $("sharedgroups");
    if (!box) return;
    try {
      const r = await fetch("/review/api/links/shared");
      if (!r.ok) return;
      const { groups } = await r.json();
      const count = $("sharedgroups-n");
      if (count) count.textContent = groups.length ? String(groups.length) : "";
      const mk = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };
      if (!groups.length) { box.replaceChildren(mk("li", "meta", "Nothing waiting.")); return; }
      box.replaceChildren(...groups.map((g) => {
        const li = mk("li", "answer");
        const picks = g.words.map((w) => {
          const lab = mk("label", "pick");
          const cb = mk("input"); cb.type = "checkbox"; cb.checked = true; cb.value = w;
          lab.append(cb, document.createTextNode(" " + w));
          return lab;
        });
        const words = mk("div", "row3"); words.append(...picks);
        const yes = mk("button", "primary", "Confirm Same Meaning"); yes.type = "button";
        const no = mk("button", null, "Not the Same"); no.type = "button";
        const act = async (path, body, done) => {
          yes.disabled = no.disabled = true;
          let x; try { x = await post(path, body); } catch { yes.disabled = no.disabled = false; status("No connection. Try again."); return; }
          if (x.ok) { li.remove(); status(done, true); checkedLinks(); return; }
          yes.disabled = no.disabled = false;
          const j = await x.json().catch(() => ({}));
          status(j.message || (expired(x) ? "Sign-in expired. Reload the page." : "Could not save. Try again."));
        };
        yes.addEventListener("click", () => {
          const chosen = picks.map((p) => p.querySelector("input")).filter((c) => c.checked).map((c) => c.value);
          if (chosen.length < 2) { status("Tick at least two words that mean the same."); return; }
          act("/review/api/links/shared/confirm", { key: g.key, words: chosen }, "Confirmed as checked pairs.");
        });
        no.addEventListener("click", () => act("/review/api/links/shared/dismiss", { key: g.key }, "Set aside."));
        const bar = mk("div", "row3"); bar.append(yes, no);
        li.append(mk("p", null, "“" + g.english + "”"), mk("div", "meta", "Untick any word that does not belong, then confirm."), words, bar);
        return li;
      }));
    } catch {}
  }

  // Owner only: after an invite, say it went, or show the one-time link when the email failed.
  function showInvite(j, to) {
    $("addrev-link").hidden = j.emailed;
    if (j.emailed) status("Added. An email with a sign-in link is on its way to " + to + ".", true);
    else { status(""); $("addrev-url").value = j.link; }
  }
  $("addrev").addEventListener("submit", async (e) => {
    e.preventDefault();
    const d = await post("/review/api/reviewers/add", { name: $("addrev-name").value, email: $("addrev-email").value });
    const j = await d.json().catch(() => ({}));
    if (!d.ok) { status(j.message || "Could not add. Check the name and email."); return; }
    showInvite(j, $("addrev-email").value.trim()); $("addrev").reset(); people();
  });
  $("addrev-copy").addEventListener("click", () => { $("addrev-url").select(); navigator.clipboard?.writeText($("addrev-url").value).catch(() => {}); });

  // Owner only: pending applications and the reviewer list.
  async function people() {
    const row = (title, sub, ...btns) => {
      const li = document.createElement("li"); li.className = "answer";
      const t = document.createElement("p"); t.textContent = title;
      const m = document.createElement("div"); m.className = "meta"; m.textContent = sub;
      li.append(t, m, ...btns); return li;
    };
    const act = (label, aria, fn) => {
      const b = document.createElement("button"); b.type = "button"; b.textContent = label; b.setAttribute("aria-label", aria);
      b.addEventListener("click", async () => { b.disabled = true; if (!(await fn())) b.disabled = false; else people(); });
      return b;
    };
    try {
      const a = await fetch("/review/api/applications");
      if (a.ok) {
        const { applications } = await a.json();
        $("apps-card").hidden = !applications.length; // shown only while someone is waiting for a decision
        $("apps").replaceChildren(...applications.map((x) => row(x.name + " <" + x.email + ">", x.note || "", ...["approve", "decline"].map((d) =>
          act(d === "approve" ? "Approve" : "Decline", (d === "approve" ? "Approve " : "Decline ") + x.name, async () => (await post("/review/api/applications/decide", { id: x.id, decision: d })).ok)))));
      }
      const r = await fetch("/review/api/reviewers");
      if (r.ok) {
        const { reviewers } = await r.json();
        $("revs-card").hidden = false;
        // One quiet entry per person, the owner first. The owner's emails (and anyone with the same name) sit
        // under one name; only an address kept in the database can be removed here.
        const tags = { owner: "owner", secret: "built in" };
        const ownerName = (reviewers.filter((x) => x.source === "owner").map((x) => x.name).find((n) => n.trim().toLowerCase() !== "owner")) || "Owner";
        const groups = new Map();
        for (const x of reviewers) {
          const k = x.source === "owner" || x.name.trim().toLowerCase() === ownerName.toLowerCase() ? "\0owner" : x.name.trim().toLowerCase();
          if (!groups.has(k)) groups.set(k, { name: k === "\0owner" ? ownerName : x.name, owner: k === "\0owner", people: [] });
          groups.get(k).people.push(x);
        }
        const ordered = [...groups.values()].sort((a, b) => (b.owner - a.owner) || a.name.localeCompare(b.name));
        $("revs").replaceChildren(...ordered.map((g) => {
          const li = document.createElement("li");
          li.className = g.people.length > 1 ? "multi" : "";
          const n = document.createElement("span"); n.className = "rn"; n.textContent = g.name;
          const rls = document.createElement("div"); rls.className = "rls";
          for (const x of g.people) {
            const line = document.createElement("div"); line.className = "rl";
            const e = document.createElement("span"); e.className = "re"; e.textContent = x.email;
            line.append(e);
            if (x.source === "db") {
              if (x.hasPassword === false) {
                const t = document.createElement("span"); t.className = "rt"; t.textContent = "invited, no password yet"; line.append(t);
                line.append(act("Resend invite", "Resend invite to " + x.email, async () => {
                  const d = await post("/review/api/reviewers/invite", { email: x.email });
                  if (!d.ok) { status((await d.json().catch(() => ({}))).message || "Could not send."); return false; }
                  showInvite(await d.json(), x.email); return false;
                }));
              }
              line.append(act("Remove", "Remove " + x.email, async () => {
                if (!confirm("Remove " + x.name + " (" + x.email + ") as a reviewer?")) return false;
                const d = await post("/review/api/reviewers/remove", { email: x.email });
                if (!d.ok) status((await d.json().catch(() => ({}))).message || "Could not remove.");
                return d.ok;
              }));
            } else if (!g.owner && tags[x.source]) {
              const t = document.createElement("span"); t.className = "rt"; t.textContent = tags[x.source]; line.append(t);
            }
            rls.append(line);
          }
          const head = document.createElement("div"); head.className = "rh"; head.append(n);
          if (g.owner) { const t = document.createElement("span"); t.className = "rt"; t.textContent = "owner"; head.append(t); }
          li.append(head, rls);
          return li;
        }));
      }
    } catch {}
  }

  // Link this browser's contributor phone id to the signed-in reviewer (for the badge on /contributors).
  const linkPhone = () => { try { const id = JSON.parse(localStorage.getItem("pd:phone")); if (id) post("/review/api/link-phone", { phoneId: id }).catch(() => {}); } catch {} };
  me().then((ok) => { if (ok) { linkPhone(); Promise.all([loadRules(), loadStyle()]).then(next).then(() => { if (lastUndo !== null) showUndo(lastUndo); }); words(); newWords(); misses(); dictFixes(); dictTidy(true); newLinks(); checkedLinks(); sharedGroups(); dashboard(); if (isOwner) { if (window.pdVisitors) window.pdVisitors(); health(); people(); } } });
})();
