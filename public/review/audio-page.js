(function () {
  var $ = function (id) { return document.getElementById(id); };
  var last = null;
  function post(path, body) {
    return fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
  function load() {
    fetch("/review/api/recordings").then(function (r) {
      if (r.status === 401) { location.replace("/review/login"); throw new Error("auth"); }
      if (r.status === 403) throw new Error("auth");
      return r.json();
    }).then(function (j) {
      $("queue").textContent = j.waiting ? j.waiting + " waiting" : "Nothing waiting. Thank you.";
      var list = $("list"); list.textContent = "";
      j.items.forEach(function (it) {
        var c = el("section", "clip");
        c.append(el("p", "pai", it.paite), el("p", "meta", it.english),
          el("p", "meta", (it.contributor || "Anonymous") + " · " + (it.durationMs / 1000).toFixed(1) + " s · " + it.createdAt));
        var a = el("audio"); a.controls = true; a.preload = "none"; a.src = "/review/api/recordings/audio?id=" + it.id; c.append(a);
        var note = el("input"); note.maxLength = 300; note.placeholder = "Note (optional)"; c.append(note);
        var row = el("div", "row3"), ok = el("button", "primary", "Accept"), no = el("button", "", "Reject");
        ok.type = no.type = "button";
        function decide(decision) {
          ok.disabled = no.disabled = true;
          post("/review/api/recordings/decide", { id: it.id, decision: decision, note: note.value }).then(function (r) {
            if (!r.ok) throw new Error();
            last = it.id; $("undo").hidden = false;
            $("status").textContent = decision === "accept" ? "Published." : "Rejected.";
            c.remove();
          }).catch(function () { ok.disabled = no.disabled = false; $("status").textContent = "Could not save. Try again."; });
        }
        ok.onclick = function () { decide("accept"); }; no.onclick = function () { decide("reject"); };
        row.append(ok, no); c.append(row); list.append(c);
      });
    }).catch(function (e) { $("queue").textContent = e.message === "auth" ? "Sign in as a reviewer to see recordings." : "Could not load recordings."; });
  }
  function loadWords() {
    fetch("/review/api/recordings/words").then(function (r) {
      if (r.status === 401 || r.status === 403) throw new Error("auth");
      return r.json();
    }).then(function (j) {
      $("wqueue").textContent = j.waiting ? j.waiting + " waiting" : "Nothing waiting.";
      var list = $("wlist"); list.textContent = "";
      j.items.forEach(function (it) {
        var c = el("section", "clip");
        c.append(el("p", "pai", it.word), el("p", "meta", (it.contributor || "Anonymous") + " · " + (it.durationMs / 1000).toFixed(1) + " s · " + it.createdAt));
        var a = el("audio"); a.controls = true; a.preload = "none"; a.src = "/review/api/recordings/words/audio?id=" + it.id; c.append(a);
        var note = el("input"); note.maxLength = 300; note.placeholder = "Note (optional)"; c.append(note);
        var row = el("div", "row3"), ok = el("button", "primary", "Accept"), no = el("button", "", "Reject");
        ok.type = no.type = "button";
        function decide(decision) {
          ok.disabled = no.disabled = true;
          post("/review/api/recordings/words/decide", { id: it.id, decision: decision, note: note.value }).then(function (r) {
            if (!r.ok) throw new Error();
            $("status").textContent = decision === "accept" ? "Published." : "Rejected.";
            c.remove();
          }).catch(function () { ok.disabled = no.disabled = false; $("status").textContent = "Could not save. Try again."; });
        }
        ok.onclick = function () { decide("accept"); }; no.onclick = function () { decide("reject"); };
        row.append(ok, no); c.append(row); list.append(c);
      });
    }).catch(function () { $("wqueue").textContent = "Could not load word recordings."; });
  }
  $("undo").onclick = function () {
    if (!last) return;
    post("/review/api/recordings/undo", { id: last }).then(function (r) {
      $("status").textContent = r.ok ? "Undone. The clip is back in the queue." : "Nothing to undo.";
      last = null; $("undo").hidden = true; load();
    });
  };
  load(); loadWords();
})();
