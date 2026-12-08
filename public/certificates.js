// /certificates: Issue buttons. /certificates/<code>: print and copy-link buttons.
(() => {
  const st = document.getElementById("ct-st");
  const say = (t) => { if (st) st.textContent = t; };
  const print = document.getElementById("ct-print");
  if (print) print.addEventListener("click", () => window.print());
  const copy = document.getElementById("ct-copy");
  if (copy) copy.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(copy.dataset.url); say("Link copied."); } catch { say(copy.dataset.url); }
  });
  document.querySelectorAll(".ct-issue").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true; say("Issuing...");
    try {
      const r = await fetch("/api/certificates/issue", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: b.dataset.kind, milestone: Number(b.dataset.m) }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.url) { location.href = j.url; return; }
      say(j.error === "not_earned" ? "That milestone is not reached yet." : "Could not issue it. Try again.");
    } catch { say("Could not issue it. Try again."); }
    b.disabled = false;
  }));
})();
