// /state-of-paite/<year>: print and copy link.
(() => {
  const p = document.getElementById("sp-print"), c = document.getElementById("sp-copy"), s = document.getElementById("sp-st");
  if (p) p.addEventListener("click", () => window.print());
  if (c) c.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(c.dataset.url); s.textContent = "Link copied."; } catch { s.textContent = "Copy the address from your browser."; }
  });
})();
