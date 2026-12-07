// One account for every page (plan 043). Asks /write/api/me once; window.pdAccount is null or {name, ...}.
// The top bar's "Sign in" link becomes the first name (linking to /write/) when signed in. Every string goes
// in through textContent only.
(function () {
  "use strict";
  var MSG = "Sign in to send. Your name goes on the contributors list.";

  function here() { return location.pathname + location.search; }

  /** Fills `box` with the sign-in card: the message, and a Sign in button that comes back to this page. */
  window.pdSignInCard = function (box, message) {
    while (box.firstChild) box.removeChild(box.firstChild);
    box.classList.add("signin-card");
    var p = document.createElement("p");
    p.textContent = message || MSG;
    var a = document.createElement("a");
    a.className = "primary";
    a.href = "/signin?next=" + encodeURIComponent(here());
    a.textContent = "Sign in";
    box.append(p, a);
  };

  /**
   * Signed out: the send area gives way to a sign-in card. Without `keep` the whole form is hidden. With `keep`
   * (a selector) only the children that do not match it are hidden, plus the submit button, so a Skip or Share
   * button stays. Safe to call again.
   */
  window.pdGate = function (form, keep, message) {
    if (!form) return;
    var card = form._pdCard;
    if (!card) {
      card = document.createElement("div");
      form._pdCard = card;
      if (keep) {
        var first = null;
        Array.prototype.forEach.call(form.children, function (c) { if (c.matches(keep)) { if (!first) first = c; } else c.hidden = true; });
        form.querySelectorAll("button[type=submit]").forEach(function (b) { b.hidden = true; });
        form.insertBefore(card, first);
      } else {
        form.hidden = true;
        form.parentNode.insertBefore(card, form);
      }
    }
    window.pdSignInCard(card, message);
  };

  var style = document.createElement("style");
  style.textContent = ".signin-card{margin:12px 0;padding:14px 16px;border:1px solid var(--line,#d8d2c4);border-radius:14px}.signin-card p{margin:0 0 10px}.signin-card a.primary{display:inline-block;padding:10px 18px;border-radius:999px;background:var(--fg,#222);color:var(--bg,#fff);text-decoration:none;font-weight:600}";
  document.head.append(style);

  window.pdAccount = null;
  window.pdAccountReady = fetch("/write/api/me", { credentials: "same-origin" })
    .then(function (r) { return r.ok ? r.json() : { writer: r.status === 401 ? null : undefined }; })
    .then(function (d) {
      // null: signed out. undefined: could not tell (offline), so nothing is gated.
      window.pdAccount = d && d.writer ? d.writer : d && d.writer === null ? null : undefined;
      var cta = document.querySelector(".dtop-cta");
      if (cta && window.pdAccount) {
        cta.textContent = String(window.pdAccount.name || "").split(/\s+/)[0] || "Account";
        cta.setAttribute("href", "/write/");
      }
      return window.pdAccount;
    })
    .catch(function () { window.pdAccount = undefined; return undefined; });
})();
