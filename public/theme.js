// Loaded in <head> on every page. The site has one look, ink on warm paper (the dark theme and its
// sun / moon switch were removed on 2 Dec 2026). This file opens the phone Menu, fills the word list's
// search from ?q=, and turns on the season.
(() => {
  try { localStorage.removeItem("pd:mode"); localStorage.removeItem("pd:theme"); } catch {} // left by the old light / dark switch
  addEventListener("DOMContentLoaded", () => {
    // Phones: the top bar's Menu button opens the list of every section (.dtop-sheet).
    const menu = document.querySelector(".dtop-menu"), sheet = document.getElementById("dtop-sheet");
    if (menu && sheet) {
      const show = (open) => { sheet.hidden = !open; menu.setAttribute("aria-expanded", String(open)); };
      menu.addEventListener("click", () => show(sheet.hidden));
      sheet.addEventListener("click", (e) => { if (e.target.closest("a")) show(false); });
      addEventListener("keydown", (e) => { if (e.key === "Escape" && !sheet.hidden) { show(false); menu.focus(); } });
      addEventListener("click", (e) => { if (!sheet.hidden && !e.target.closest(".dtop")) show(false); });
    }
    // The top bar's search sends /glossary?q=word: fill the word list's own search box and run it.
    const q = new URLSearchParams(location.search).get("q"), box = location.pathname === "/glossary" && document.getElementById("q");
    if (q && box) { box.value = q.slice(0, 80); box.dispatchEvent(new Event("input", { bubbles: true })); }
  });
})();
// The season. The site is the paper look all year except December (1 Dec 00:00 to 31 Dec 23:59, phone
// time), when it turns to Christmas (christmas.js, loaded only then). ?season=christmas previews it any
// day; ?season=none shows the plain look.
(() => {
  const d = document.documentElement;
  const m = new Date().getMonth() + 1;
  const asked = new URLSearchParams(location.search).get("season");
  const season = asked !== null ? asked : m === 12 ? "christmas" : "";
  if (season !== "christmas") return;
  d.dataset.season = "christmas";
  const s = document.createElement("script");
  s.src = "/christmas.js"; s.defer = true;
  document.head.append(s);
})();

// Wide screens: the top bar's "More" list closes on a click outside it, on Escape, or when another opens.
document.addEventListener("click", (e) => {
  for (const d of document.querySelectorAll(".dtop-more[open]")) if (!d.contains(e.target)) d.open = false;
});
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  for (const d of document.querySelectorAll(".dtop-more[open]")) { d.open = false; d.querySelector("summary")?.focus(); }
});
