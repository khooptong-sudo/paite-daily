// Public writing page: count the read once, and comment as a signed-in Laikung Pa'n account.
// The page is the same for everyone, so the comment area is built here from GET /write/api/me.
(function () {
  var m = document.querySelector("main[data-slug]"); if (!m) return;
  var slug = m.dataset.slug;
  var next = encodeURIComponent("/writings/" + slug + "#comment");
  function post(path, body) {
    return fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), keepalive: true });
  }
  function el(tag, text, attrs) {
    var n = document.createElement(tag); if (text) n.textContent = text;
    if (attrs) for (var k in attrs) n.setAttribute(k, attrs[k]);
    return n;
  }
  function signInLink(text, create) { return el("a", text, { href: "/write/?next=" + next + (create ? "&mode=up" : "") }); }
  post("/api/writings/read", { slug: slug }).catch(function () {});

  var box = document.getElementById("cbox"); if (!box) return;
  box.id = "comment";
  var list = m.querySelector(".wcomments ul");

  function addComment(c) {
    var li = el("li", "", { "data-id": c.id }), b = el("b", c.name), p = el("p");
    c.body.split("\n").forEach(function (line, i) { if (i) p.appendChild(el("br")); p.appendChild(document.createTextNode(line)); });
    li.appendChild(b); li.appendChild(p); list.appendChild(li);
    var em = m.querySelector(".wcomments .wempty"); if (em) em.remove();
  }
  function reportButtons(state) {
    list.querySelectorAll("li[data-id]").forEach(function (li) {
      if (li.querySelector(".wreport")) return;
      if (state !== "ok") {
        var a = signInLink("Report"); a.className = "wreport wmeta"; li.appendChild(document.createTextNode(" ")); li.appendChild(a); return;
      }
      var btn = el("button", "Report", { type: "button", class: "wreport" });
      btn.addEventListener("click", function () {
        btn.disabled = true;
        post("/api/writings/comment/report", { id: Number(li.dataset.id) }).then(function (r) { btn.textContent = r.ok ? "Reported. Thank you." : "Could not report"; if (!r.ok) btn.disabled = false; })
          .catch(function () { btn.textContent = "Could not report"; btn.disabled = false; });
      });
      li.appendChild(document.createTextNode(" ")); li.appendChild(btn);
    });
  }
  function signedOut() {
    box.appendChild(el("h3", "Leave a comment"));
    var p = el("p"); var a = signInLink("Sign in to comment"); a.className = "wbtn"; p.appendChild(a); box.appendChild(p);
    var q = el("p", "No account? ", { class: "wmeta" }); q.appendChild(signInLink("Create one — it's free.", true)); box.appendChild(q);
    reportButtons("out");
  }
  function unconfirmed(me) {
    box.appendChild(el("h3", "Leave a comment"));
    box.appendChild(el("p", "Please confirm your email to comment."));
    var btn = el("button", "Send the Link Again", { type: "button" }), msg = el("span", "", { role: "status" });
    btn.addEventListener("click", function () {
      btn.disabled = true;
      post("/write/api/link", { email: me.email, purpose: "verify" }).then(function () { msg.textContent = " A new link is on its way."; }).catch(function () { msg.textContent = " Could not send. Please try again."; btn.disabled = false; });
    });
    box.appendChild(btn); box.appendChild(msg);
    reportButtons("out");
  }
  function form(me) {
    var f = el("form", "", { novalidate: "" }), t = el("textarea", "", { name: "body", rows: "4", maxlength: "1000", required: "", "aria-label": "Comment" });
    var btn = el("button", "Post Comment", { type: "submit" }), msg = el("span", "", { role: "status" });
    f.appendChild(el("h3", "Leave a comment"));
    f.appendChild(el("p", "Commenting as " + me.name, { class: "wmeta" }));
    f.appendChild(t);
    f.appendChild(el("p", "Your comment is public. Your name is shown with your comment. Your email is never shown.", { class: "wmeta" }));
    f.appendChild(btn); f.appendChild(document.createTextNode(" ")); f.appendChild(msg);
    f.addEventListener("submit", function (e) {
      e.preventDefault(); btn.disabled = true; msg.textContent = "Posting…";
      fetch("/api/writings/comment", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug: slug, body: t.value }) })
        .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
        .then(function (x) {
          if (!x.ok) { msg.textContent = x.d.error === "rate_limited" ? "You have commented a lot. Please try again later." : x.d.error === "sign_in" ? "Please sign in again." : x.d.error === "verify_email" ? "Please confirm your email first." : x.d.error === "blocked" ? "This account cannot comment." : "Please write 1 to 1000 characters."; return; }
          addComment(x.d.comment); reportButtons("ok");
          t.value = ""; msg.textContent = "Thank you. Your comment is up.";
        }).catch(function () { msg.textContent = "Could not post. Please try again."; }).then(function () { btn.disabled = false; });
    });
    box.appendChild(f);
    reportButtons("ok");
  }
  fetch("/write/api/me", { credentials: "same-origin" })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (d) { return d && d.writer ? d.writer : null; }, function () { return null; })
    .then(function (me) { if (!me) signedOut(); else if (!me.verified) unconfirmed(me); else form(me); });
})();
