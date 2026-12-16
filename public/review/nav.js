// The reviewers' bar: one menu on every /review page (not the sign-in page), so a reviewer can move
// between sections, go back to the site, or sign out from anywhere. Put the script tag right after
// <main>: it writes the bar in place before the rest of the page draws, so nothing jumps.
(() => {
  const here = location.pathname.replace(/\.html$/, "").replace(/\/+$/, "") || "/";
  const links = [
    ["/review", "Sentences"],
    ["/review/proverbs", "Pau Upa"],
    ["/rules", "Spelling Danbu"],
    ["/review/audio", "Recordings"],
    ["/review/say-voice", "Voice questions"],
    ["/review/oral", "Oral histories"],
    ["/review/elder", "Ask an Elder"],
    ["/review/attempts", "Learner attempts"],
    ["/review/new-words", "New words"],
    ["/review/style", "Laigelhdan"],
    ["/review/wiki", "Paite Wiki"],
    ["/review/writings", "Laikung Pa'n"],
    ["/review/songs", "Songs"],
    ["/review/mine", "My reviews"],
  ];
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const items = links.map(([href, label]) =>
    `<a class="rvbar-l" href="${href}"${href === here ? ' aria-current="page"' : ""}>${esc(label)}</a>`).join("");
  const html =
    `<div class="rvbar">` +
      `<div class="rvbar-u"><span class="rvbar-k">Paite Review</span>` +
        `<a class="rvbar-site" href="/">Paite Daily</a>` +
        `<button type="button" class="rvbar-out">Sign out</button></div>` +
      `<nav class="rvbar-nav" aria-label="Review sections">${items}</nav>` +
    `</div>`;
  const me = document.currentScript;
  if (me) me.insertAdjacentHTML("afterend", html);
  else document.addEventListener("DOMContentLoaded", () => document.querySelector("main")?.insertAdjacentHTML("afterbegin", html));

  // The reviewer's name beside Sign out (the page header that used to hold it is hidden by the site theme).
  fetch("/review/api/me").then((r) => r.ok ? r.json() : null).then((m) => {
    const u = document.querySelector(".rvbar-u");
    if (!m || !m.name || !u) return;
    const n = document.createElement("span"); n.className = "rvbar-who"; n.textContent = m.name;
    u.querySelector(".rvbar-site").before(n);
  }).catch(() => {});

  document.addEventListener("click", async (e) => {
    const b = e.target.closest && e.target.closest(".rvbar-out");
    if (!b) return;
    b.disabled = true;
    try { await fetch("/review/api/logout", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }); } catch {}
    location.replace("/review/login");
  });
  // Keep the current section in view when the bar scrolls sideways on a phone.
  addEventListener("DOMContentLoaded", () => document.querySelector('.rvbar-nav [aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "center" }));
})();
