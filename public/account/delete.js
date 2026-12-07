// /account/delete: signed in, confirm by typing DELETE. Text goes in through textContent only.
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var go = function () {
    if (!window.pdAccountReady) return;
    window.pdAccountReady.then(function (a) {
      if (a) { $("del").hidden = false; return; }
      var l = document.createElement("a");
      l.href = "/signin?next=" + encodeURIComponent("/account/delete");
      l.textContent = "Sign in to delete your account";
      $("out").append(l);
    });
  };
  document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", go) : go();
  $("del").addEventListener("submit", function (e) {
    e.preventDefault();
    var m = $("msg");
    if ($("confirm").value.trim() !== "DELETE") { m.textContent = "Type DELETE (capital letters) to confirm."; return; }
    m.textContent = "Deleting…";
    fetch("/write/api/account/delete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ confirm: "DELETE" }), credentials: "same-origin" })
      .then(function (r) { if (!r.ok) throw new Error(); $("del").hidden = true; m.textContent = "Your account is deleted. Thank you for helping."; })
      .catch(function () { m.textContent = "Could not delete. Please try again."; });
  });
})();
