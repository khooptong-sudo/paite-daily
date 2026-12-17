(function () {
  var $ = function (id) { return document.getElementById(id); };
  var need = 2;

  function h(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }
  var last = null;
  function remember(id) {
    last = id;
    document.getElementById("undoWrap").hidden = false;
  }
  function say(msg) {
    var el = $("status");
    el.textContent = msg; el.classList.add("on");
    clearTimeout(say.t); say.t = setTimeout(function () { el.classList.remove("on"); }, 2800);
  }
  function post(url, body) {
    return fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, body: j }; }); })
      .catch(function () { return { ok: false, body: { message: "That did not go through. Check your connection and try again." } }; });
  }

  // The eyebrow names the kind and lets the reviewer change it: proverb or idiom.
  function kindSwitch(id, kind, prefix) {
    var row = h("p", "eyebrow", prefix + " ");
    var sel = document.createElement("select");
    sel.setAttribute("aria-label", "Proverb or idiom");
    sel.style.cssText = "width:auto;padding:2px 6px;font:inherit;border-radius:8px";
    [["proverb", "Proverb"], ["idiom", "Idiom"]].forEach(function (o) {
      var opt = document.createElement("option"); opt.value = o[0]; opt.textContent = o[1]; sel.appendChild(opt);
    });
    sel.value = kind === "idiom" ? "idiom" : "proverb";
    sel.onchange = function () {
      var was = sel.value === "idiom" ? "proverb" : "idiom";
      post("/review/api/proverbs/kind", { proverbId: id, kind: sel.value }).then(function (res) {
        if (res.ok) say("Saved as " + (sel.value === "idiom" ? "an idiom." : "a proverb."));
        else { sel.value = was; say("Could not change it. Try again."); }
      });
    };
    row.appendChild(sel);
    return row;
  }

  // A candidate fills one side of the saying; the correction goes back on that side.
  function langOf(side) { return side === "english" ? "en" : "pck"; }
  function correction(body, side, value) {
    body[side === "english" ? "finalEnglish" : "finalPaite"] = value;
    return body;
  }

  // ---- a saying with candidate lines -------------------------------------
  function answerCard(a, secondPass) {
    var card = h("section", "card");
    card.appendChild(kindSwitch(a.proverb_id, a.kind, a.side === "english" ? "Paite" : "English"));
    card.appendChild(h("p", "prompt", a.source || "(no line yet)"));
    card.appendChild(h("p", "help", secondPass
      ? "One reviewer has approved a line for this Pau Upa. Check it and confirm, or correct it first."
      : "Pick the line that reads best. Correct it in the box if it needs it."));

    var blocks = [];

    // What is already on the page, if anything. The reviewer compares against it
    // and may correct it in place.
    var publishedBlock = null;
    if (a.published) {
      var pb = h("div", "block pub");
      pb.appendChild(h("p", "txt", a.published));
      pb.appendChild(h("p", "meta", "Published"));
      var pta = document.createElement("textarea"); pta.dataset.editor = "plain"; pta.lang = langOf(a.side); pta.spellcheck = false;
      pta.value = a.published;
      pta.setAttribute("aria-label", "Correct the published line");
      pb.appendChild(pta);
      var prow = h("div", "row");
      var pok = h("button", "accept", "Accept this");
      prow.appendChild(pok);
      pb.appendChild(prow);
      card.appendChild(pb);
      publishedBlock = { el: pb, ta: pta, ok: pok };

      pok.addEventListener("click", function () {
        pok.disabled = true;
        post("/review/api/proverbs/save", correction({ proverbId: a.proverb_id, acceptPublished: true }, a.side || "paite", pta.value))
          .then(function (res) {
            if (res.ok) { card.remove(); say("Published line updated."); }
            else { pok.disabled = false; say((res.body && res.body.message) || "That did not go through."); }
          });
      });
    }

    a.candidates.forEach(function (c) {
      var block = h("div", "block");
      block.appendChild(h("p", "txt", c.text));
      block.appendChild(h("p", "meta", (c.contributor_name || "an unnamed contributor") + " \u00b7 " + String(c.created_at).slice(0, 10)));
      var ta = document.createElement("textarea"); ta.dataset.editor = "plain"; ta.lang = langOf(c.side); ta.spellcheck = false;
      ta.value = c.text;
      ta.setAttribute("aria-label", "Correct this line");
      block.appendChild(ta);
      var lab = h("label", "check");
      var box = document.createElement("input");
      box.type = "checkbox";
      lab.appendChild(box); lab.appendChild(h("span", null, "Also correct (keep as variant)"));
      block.appendChild(lab);
      var row = h("div", "row");
      var ok = h("button", "accept", a.current_paite ? "Accept this one instead" : "Accept and publish");
      var no = h("button", "reject", "Reject this line");
      row.append(ok, no);
      block.appendChild(row);
      card.appendChild(block);

      blocks.push({ c: c, el: block, ta: ta, box: box });

      ok.addEventListener("click", function () {
        // One click. The correction in the box, the ticks on the other lines and
        // the note all go with it, so there is no separate Save.
        var idx = blocks.findIndex(function (b) { return b.el === block; });
        var variants = blocks.filter(function (b, i) { return i !== idx && b.box.checked; }).map(function (b) { return b.c.id; });
        [ok, no].forEach(function (b) { b.disabled = true; });
        post("/review/api/proverbs/save", correction({
          proverbId: a.proverb_id,
          acceptAnswerId: c.id,
          alsoCorrect: variants,
          // A ticked line is kept with the reviewer's corrected text.
          variantEdits: Object.fromEntries(blocks.filter(function (b, i) { return i !== idx && b.box.checked && b.ta.value.trim() && b.ta.value.trim() !== b.c.text; }).map(function (b) { return [b.c.id, b.ta.value]; })),
          note: note.value,
        }, c.side || a.side || "paite", ta.value)).then(function (res) {
          if (!res.ok) { [ok, no].forEach(function (b) { b.disabled = false; }); say((res.body && res.body.message) || "That did not go through."); return; }
          card.remove();
          remember(a.proverb_id);
          say(res.body.waiting ? "Recorded. One more reviewer needed." : "Published.");
        }).catch(function () { [ok, no].forEach(function (b) { b.disabled = false; }); say("Network error. Try again."); });
      });

      no.addEventListener("click", function () {
        [ok, no].forEach(function (b) { b.disabled = true; });
        post("/review/api/proverbs/answer", { id: c.id, accept: false }).then(function (res) {
          if (res.ok) { block.remove(); say("Line rejected."); }
          else { [ok, no].forEach(function (b) { b.disabled = false; }); say((res.body && res.body.message) || "That did not go through."); }
        });
      });
    });

    var noteLab = h("label", "field", "Note (optional)");
    var note = document.createElement("input");
    note.className = "note";
    note.type = "text";
    note.placeholder = "Why you corrected it, or anything the next reviewer should know.";
    card.appendChild(noteLab);
    card.appendChild(note);

    var actions = h("div", "actions");
    var skip = h("button", "reject", "Skip for now");
    var rejAll = h("button", "reject", "Reject all");
    var retire = h("button", "danger", "Retire Pau Upa");
    actions.append(skip, rejAll, retire);
    card.appendChild(actions);

    skip.addEventListener("click", function () {
      skip.disabled = true;
      post("/review/api/proverbs/skip", { proverbId: a.proverb_id }).then(function (res) {
        if (res.ok) { card.remove(); say("Skipped. It stays in the queue for everyone else."); }
        else { skip.disabled = false; say("That did not go through."); }
      });
    });

    rejAll.addEventListener("click", function () {
      rejAll.disabled = true;
      post("/review/api/proverbs/save", { proverbId: a.proverb_id, rejectAll: true }).then(function (res) {
        if (res.ok) { card.remove(); remember(a.proverb_id); say("Every line on this Pau Upa rejected."); }
        else { rejAll.disabled = false; say("That did not go through."); }
      });
    });

    retire.addEventListener("click", function () {
      retire.disabled = true;
      post("/review/api/proverbs/save", { proverbId: a.proverb_id, retire: true }).then(function (res) {
        if (res.ok) { card.remove(); remember(a.proverb_id); say("Pau Upa retired."); }
        else { retire.disabled = false; say("That did not go through."); }
      });
    });

    return card;
  }

  // ---- a whole submitted saying, no candidates ---------------------------
  function pairCard(p) {
    var card = h("section", "card");
    card.appendChild(kindSwitch(p.id, p.kind, "Submitted"));
    card.appendChild(h("p", "prompt", p.english));
    card.appendChild(h("p", "txt", p.paite));
    card.appendChild(h("p", "meta", (p.contributor_name || "an unnamed contributor") + " \u00b7 " + p.created_at));
    var actions = h("div", "actions");
    var ok = h("button", "accept", "Accept this");
    var no = h("button", "danger", "Reject");
    actions.append(ok, no);
    card.appendChild(actions);
    ok.addEventListener("click", function () {
      [ok, no].forEach(function (b) { b.disabled = true; });
      post("/review/api/proverbs/pair", { id: p.id, accept: true }).then(function (res) {
        if (res.ok) { card.remove(); say(res.body.waiting ? "Recorded. One more reviewer needed." : "Published."); }
        else { [ok, no].forEach(function (b) { b.disabled = false; }); say("That did not go through."); }
      });
    });
    no.addEventListener("click", function () {
      [ok, no].forEach(function (b) { b.disabled = true; });
      post("/review/api/proverbs/pair", { id: p.id, accept: false }).then(function (res) {
        if (res.ok) { card.remove(); say("Rejected."); }
        else { [ok, no].forEach(function (b) { b.disabled = false; }); say("That did not go through."); }
      });
    });
    return card;
  }

  function empty(box, text) { box.appendChild(h("p", "empty", text)); }

  document.getElementById("undoLast").addEventListener("click", function (e) {
    if (last === null) return;
    e.target.disabled = true;
    post("/review/api/proverbs/undo", { proverbId: last }).then(function (res) {
      if (res.ok) { location.reload(); return; }
      e.target.disabled = false; say("Nothing to undo there.");
    });
  });

  fetch("/review/api/proverbs", { headers: { accept: "application/json" } })
    .then(function (r) { if (r.status === 401) location.replace("/review/login"); if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(function (d) {
      need = d.required || 2;
      // Group candidates by saying, so one card carries every line for it.
      var bySaying = {};
      d.answers.forEach(function (a) {
        var key = a.proverb_id;
        if (!bySaying[key]) bySaying[key] = { proverb_id: key, kind: a.kind, side: a.side, source: a.source, candidates: [], accepts: 0, mine: 0 };
        bySaying[key].candidates.push(a);
        bySaying[key].accepts = Math.max(bySaying[key].accepts, a.accepts);
        bySaying[key].mine = Math.max(bySaying[key].mine, a.mine);
        bySaying[key].published = bySaying[key].published || a.published || null;
      });
      var cards = Object.keys(bySaying).map(function (k) { return bySaying[k]; });
      var firsts = cards.filter(function (c) { return !c.published && c.mine === 0; });
      var seconds = cards.filter(function (c) { return c.published && c.mine === 0; });
      var held = cards.filter(function (c) { return c.mine > 0; });

      $("n-first").textContent = firsts.length;
      $("n-second").textContent = seconds.length;
      $("n-pairs").textContent = d.pairs.length;
      $("count").textContent = firsts.length + seconds.length + d.pairs.length + " waiting, " + held.length + " held by you.";

      if (!seconds.length) empty($("second"), "Nothing waiting for a second look.");
      if (!firsts.length) empty($("first"), "Nothing waiting.");
      if (!d.pairs.length) empty($("pairs"), "Nothing waiting.");

      seconds.forEach(function (c) { $("second").appendChild(answerCard(c, true)); });
      firsts.forEach(function (c) { $("first").appendChild(answerCard(c, false)); });
      d.pairs.forEach(function (p) { $("pairs").appendChild(pairCard(p)); });
    })
    .catch(function () { $("count").textContent = "Could not load the queue. Reload to try again."; });
})();
