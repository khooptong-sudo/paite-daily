// Public writing page: count the read once, and post comments (name, WhatsApp number, text, Turnstile).
(function () {
  var m = document.querySelector("main[data-slug]"); if (!m) return;
  var slug = m.dataset.slug;
  function post(path, body) {
    return fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), keepalive: true });
  }
  post("/api/writings/read", { slug: slug }).catch(function () {});
  var f = document.getElementById("cform"); if (!f) return;
  var msg = document.getElementById("cmsg"), wid = null, waiter = null;
  var ready = new Promise(function (r) { window.onTurnstileLoad = r; });
  function token() {
    return new Promise(function (res, rej) {
      var t = setTimeout(function () { rej(new Error("t")); }, 15000);
      waiter = { resolve: function (v) { clearTimeout(t); res(v); }, reject: function (e) { clearTimeout(t); rej(e); } };
      ready.then(function () {
        if (wid === null) wid = window.turnstile.render("#turnstile", { sitekey: document.body.dataset.sitekey, appearance: "interaction-only", callback: function (v) { waiter && waiter.resolve(v); }, "error-callback": function () { waiter && waiter.reject(new Error("t")); } });
        else window.turnstile.reset(wid);
      });
    });
  }
  f.addEventListener("submit", function (e) {
    e.preventDefault();
    var btn = f.querySelector("button"); btn.disabled = true; msg.textContent = "Posting…";
    token().then(function (tk) {
      return fetch("/api/writings/comment", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug: slug, name: f.name.value, phone: f.phone.value, body: f.body.value, turnstileToken: tk }) });
    }).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); }).then(function (x) {
      if (!x.ok) { msg.textContent = x.d.error === "rate_limited" ? "You have commented a lot. Please try again later." : "Please check the name, the number (8 to 15 digits) and the comment."; return; }
      var li = document.createElement("li"), b = document.createElement("b"), p = document.createElement("p");
      b.textContent = x.d.comment.name; p.textContent = x.d.comment.body; li.appendChild(b); li.appendChild(p);
      m.querySelector(".wcomments ul").appendChild(li);
      var em = m.querySelector(".wcomments .wempty"); if (em) em.remove();
      f.body.value = ""; msg.textContent = "Thank you. Your comment is up.";
    }).catch(function () { msg.textContent = "Could not post. Please try again."; }).then(function () { btn.disabled = false; });
  });
})();
