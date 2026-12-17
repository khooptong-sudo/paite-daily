(function () {
  var $ = function (id) { return document.getElementById(id); };
  function post(path, body) { return fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
  function load() {
    fetch("/review/api/say-voice").then(function (r) {
      if (r.status === 401) { location.replace("/review/login"); throw new Error("auth"); }
      if (r.status === 403) throw new Error("auth");
      return r.json();
    }).then(function (j) {
      $("queue").textContent = j.waiting ? j.waiting + " waiting" : "Nothing waiting. Thank you.";
      var list = $("list"); list.textContent = "";
      j.items.forEach(function (it) {
        var c = el("section", "clip");
        c.append(el("p", "meta", (it.duration_ms / 1000).toFixed(1) + " s · " + new Date(it.created_at).toISOString().slice(0, 16).replace("T", " ")));
        var a = el("audio"); a.controls = true; a.preload = "none"; a.src = "/review/api/say-voice/" + it.id + "/audio"; c.append(a);
        var t = el("input"); t.maxLength = 120; t.placeholder = "The question, in English"; t.setAttribute("aria-label", "The question, in English"); c.append(t);
        var row = el("div", "row3"), ok = el("button", "primary", "Save question"), no = el("button", "", "Decline");
        ok.type = no.type = "button";
        function act(kind, body, msg) {
          ok.disabled = no.disabled = true;
          post("/review/api/say-voice/" + it.id + "/" + kind, body).then(function (r) {
            if (!r.ok) throw new Error();
            $("status").textContent = msg; c.remove();
          }).catch(function () { ok.disabled = no.disabled = false; $("status").textContent = "Could not save. Try again."; });
        }
        ok.onclick = function () { if (t.value.trim().length < 2) { $("status").textContent = "Write the question first."; return; } act("write", { english: t.value }, "Saved."); };
        no.onclick = function () { if (confirm("Are you sure? The recording will be deleted.")) act("decline", {}, "Declined."); };
        row.append(ok, no); c.append(row); list.append(c);
      });
    }).catch(function (e) { $("queue").textContent = e.message === "auth" ? "Sign in as a reviewer to see voice questions." : "Could not load voice questions."; });
  }
  load();
})();
