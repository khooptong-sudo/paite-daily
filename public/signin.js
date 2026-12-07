// /signin: Google, Facebook, or email and password; create an account; forgot password. Every way of signing in
// returns to ?next= (same-site paths only, as the server checks too). Text goes in through textContent only.
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var q = new URLSearchParams(location.search);

  // Same rule as the server (src/accounts.ts safeNext): a path on this site, never "//x", "/\x" or anything with control characters.
  function safeNext(v) {
    if (typeof v !== "string" || v.length > 300 || v.charAt(0) !== "/" || v.indexOf("//") === 0 || v.indexOf("/\\") === 0 || /[\u0000-\u001F\u007F\\]/.test(v)) return "/";
    return v;
  }
  var next = safeNext(q.get("next"));

  var ERR = {
    google: "Google sign-in did not finish. Please try again.",
    facebook: "Facebook sign-in did not finish. Please try again.",
    blocked: "This account cannot be used.",
    taken: "That account is already connected to another Paite Daily account.",
    rate: "Too many tries. Please wait a while and try again.",
    off: "That way of signing in is not available yet.",
    signin: "Please sign in first."
  };
  var CALL_ERR = {
    bad_login: "The email or password is not right.",
    rate_limited: "Too many tries. Please wait a while and try again.",
    blocked: "This account has been blocked."
  };
  function say(text, bad) { var m = $("msg"); m.textContent = text || ""; m.className = "msg" + (bad ? " err" : ""); }
  if (q.get("e")) say(ERR[q.get("e")] || "Sign-in did not finish. Please try again.", true);

  function post(path, body) {
    return fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin" })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, status: r.status, d: d }; }); },
        function () { return { ok: false, status: 0, d: {} }; });
  }
  var problem = function (r) { return CALL_ERR[r.d.error] || r.d.message || (r.status === 0 ? "No connection. Please try again." : "Something went wrong. Please try again."); };
  function done() { location.assign(next); }

  // ---- which providers are on
  var siteKey = "";
  fetch("/auth/providers").then(function (r) { return r.json(); }).then(function (p) {
    siteKey = p.turnstileSiteKey || "";
    var box = $("providers");
    [["google", "Continue with Google"], ["facebook", "Continue with Facebook"]].forEach(function (x) {
      if (!p[x[0]]) return;
      var a = document.createElement("a");
      a.className = "prov";
      a.href = "/auth/" + x[0] + "/start?next=" + encodeURIComponent(next);
      a.textContent = x[1];
      box.append(a);
    });
    if (p.whatsapp) {
      var b = document.createElement("button");
      b.type = "button"; b.className = "prov"; b.textContent = "Continue with WhatsApp";
      b.addEventListener("click", function () { whatsapp(b); });
      box.append(b);
    }
    $("or").hidden = !box.firstChild;
  }).catch(function () { /* the email form still works */ });

  // ---- WhatsApp: show a code, the person sends it from WhatsApp, we poll until the server has seen it
  var waTimer = 0;
  function whatsapp(btn) {
    btn.disabled = true;
    say("Getting your code…");
    post("/auth/whatsapp/start", { next: next }).then(function (r) {
      btn.disabled = false;
      if (!r.ok || !r.d.code || !r.d.link) { say(problem(r), true); return; }
      say("");
      var box = $("wa");
      if (!box) { box = document.createElement("div"); box.id = "wa"; box.className = "wa"; btn.parentNode.append(box); }
      box.textContent = "";
      var big = document.createElement("p"); big.className = "wa-code"; big.textContent = r.d.code;
      var open = document.createElement("a"); open.className = "prov"; open.href = r.d.link; open.target = "_blank"; open.rel = "noopener"; open.textContent = "Open WhatsApp";
      var how = document.createElement("p"); how.className = "meta"; how.textContent = "Press send in WhatsApp, then come back here.";
      box.append(big, open, how);
      if (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) location.href = r.d.link;
      clearInterval(waTimer);
      var until = Date.now() + 10 * 60 * 1000;
      waTimer = setInterval(function () {
        if (Date.now() > until) { clearInterval(waTimer); say("That code has expired. Please start again.", true); return; }
        fetch("/auth/whatsapp/status", { credentials: "same-origin" }).then(function (x) { return x.json(); }).then(function (d) {
          if (d.state === "done") { clearInterval(waTimer); location.assign(safeNext(d.next)); }
          else if (d.state === "expired") { clearInterval(waTimer); say("That code has expired. Please start again.", true); }
          else if (d.state === "taken" || d.state === "blocked") { clearInterval(waTimer); say(ERR[d.state], true); }
        }).catch(function () { /* try again on the next tick */ });
      }, 2000);
    });
  }

  // ---- email and password
  $("in-form").addEventListener("submit", function (e) {
    e.preventDefault();
    say("Signing in…");
    post("/write/api/login", { email: $("email").value.trim(), password: $("password").value }).then(function (r) { if (r.ok) done(); else say(problem(r), true); });
  });

  // ---- create an account (Turnstile, as on /write/)
  var ts = { token: "", id: null, mounted: false };
  function mountTurnstile() {
    if (ts.mounted) return;
    ts.mounted = true;
    var ready = new Promise(function (res) { if (window.turnstile) res(); else window.onTurnstileLoad = res; });
    ready.then(function () {
      ts.id = window.turnstile.render($("tsbox"), { sitekey: siteKey, callback: function (v) { ts.token = v; }, "expired-callback": function () { ts.token = ""; }, "error-callback": function () { ts.token = ""; } });
    });
  }
  $("up-form").addEventListener("submit", function (e) {
    e.preventDefault();
    if (!ts.token) { say("Please wait for the check below to finish, then try again.", true); return; }
    say("Creating your account…");
    post("/write/api/signup", { name: $("up-name").value.trim(), email: $("up-email").value.trim(), password: $("up-password").value, turnstileToken: ts.token }).then(function (r) {
      if (r.ok) {
        // An address that already has an account gets the same answer but no sign-in; it is emailed instead.
        fetch("/write/api/me", { credentials: "same-origin" }).then(function (m) { if (m.ok) done(); else say("Check your email: there is a message about your account.", false); });
        return;
      }
      ts.token = ""; if (ts.id !== null && window.turnstile) window.turnstile.reset(ts.id);
      say(problem(r), true);
    });
  });

  // ---- forgot password
  $("lost-form").addEventListener("submit", function (e) {
    e.preventDefault();
    post("/write/api/link", { email: $("lost-email").value.trim(), purpose: "reset" }).then(function (r) {
      say(r.ok ? "If there is an account for this address, a link to choose a new password is on its way." : problem(r), !r.ok);
    });
  });

  function mode(m) {
    $("in-form").hidden = m !== "in"; $("up-form").hidden = m !== "up"; $("lost-form").hidden = m !== "lost";
    $("show-up").hidden = m === "up"; $("show-lost").hidden = m === "lost"; $("show-in").hidden = m === "in";
    say("");
    if (m === "up") mountTurnstile();
  }
  $("show-up").addEventListener("click", function () { mode("up"); });
  $("show-lost").addEventListener("click", function () { mode("lost"); });
  $("show-in").addEventListener("click", function () { mode("in"); });

  // Already signed in: say so and offer the way on.
  (function () {
    var go = function () {
      if (!window.pdAccountReady) return;
      window.pdAccountReady.then(function (a) {
        if (!a) return;
        var m = $("msg");
        m.textContent = "You are signed in as " + a.name + ". ";
        var l = document.createElement("a"); l.href = next; l.textContent = "Continue"; m.append(l);
      });
    };
    document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", go) : go();
  })();
})();
