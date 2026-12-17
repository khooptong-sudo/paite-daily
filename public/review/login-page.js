(() => {
  const $ = (id) => document.getElementById(id);
  const status = (m, ok = false) => { $("status").textContent = m; $("status").className = "status " + (ok ? "ok" : m ? "err" : ""); };
  const post = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const show = (id) => { for (const s of ["signin", "link", "set"]) $(s).hidden = s !== id; status(""); };
  const SLOW = "Too many tries. Wait 15 minutes and try again.";
  const DOWN = "Could not reach the server. Check your connection and try again.";

  // The one-time token arrives after the #, which the browser keeps to itself. Take it out of the address bar at once.
  // hashchange covers a link opened in a tab that already shows this page, where the script does not run again.
  let token = null;
  function takeToken() {
    const m = /^#set=([0-9a-f]{64})$/.exec(location.hash);
    if (location.hash) history.replaceState(null, "", location.pathname);
    if (m) { token = m[1]; show("set"); $("new1").focus(); }
    return !!m;
  }
  addEventListener("hashchange", takeToken);

  async function submit(button, fn) {
    button.disabled = true;
    try { await fn(); } catch { status(DOWN); } finally { button.disabled = false; }
  }

  $("signin-form").addEventListener("submit", (e) => {
    e.preventDefault();
    submit($("signin-go"), async () => {
      const r = await post("/review/api/login", { email: $("email").value, password: $("password").value });
      if (r.ok) { location.replace("/review"); return; }
      status(r.status === 429 ? SLOW : r.status === 401 ? "That email and password do not match. Try again, or set a new password below." : "Could not sign in. Try again.");
    });
  });

  $("link-form").addEventListener("submit", (e) => {
    e.preventDefault();
    submit($("link-go"), async () => {
      const r = await post("/review/api/password/link", { email: $("link-email").value });
      if (r.ok) status("If that email belongs to a reviewer, the link is on its way. Check your spam folder too.", true);
      else status(r.status === 429 ? "Too many requests. Wait 15 minutes and try again." : "Could not send the link. Try again.");
    });
  });

  $("set-form").addEventListener("submit", (e) => {
    e.preventDefault();
    if ($("new1").value !== $("new2").value) { status("The two passwords are not the same."); return; }
    submit($("set-go"), async () => {
      const r = await post("/review/api/password/set", { token, password: $("new1").value });
      if (r.ok) { location.replace("/review"); return; }
      const j = await r.json().catch(() => ({}));
      if (j.error === "weak_password") status("Use at least 8 characters.");
      else if (j.error === "bad_link") { show("link"); status("That link has been used or has run out. Ask for a new one."); }
      else status("Could not save the password. Try again.");
    });
  });

  $("to-link").addEventListener("click", () => { $("link-email").value = $("email").value; show("link"); $("link-email").focus(); });
  $("to-signin").addEventListener("click", () => { show("signin"); $("email").focus(); });

  // No link in hand and already signed in: go straight to the review page.
  if (!takeToken()) fetch("/review/api/me").then((r) => { if (r.ok) location.replace("/review"); }).catch(() => {});
})();
