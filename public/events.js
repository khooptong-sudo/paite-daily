// /events/<slug>: the share picture (sharecard.js) and, for the owner only, Highlight buttons on story entries.
(() => {
  const st = document.getElementById("ev-st");
  const share = document.getElementById("ev-share");
  if (share) share.addEventListener("click", async () => {
    st.textContent = "Making the picture...";
    const d = share.dataset;
    st.textContent = await window.pdShareCard.share("event", { paite: d.title, english: d.goal, site: "paite.lamkalabs.com/events/" + d.slug, url: d.url, slug: d.slug }, d.dates);
  });
  const list = document.querySelector(".ev-entries");
  if (!list) return;
  fetch("/admin/api/me").then((r) => (r.ok ? r.json() : null)).then((m) => {
    if (!m || !m.superuser) return;
    list.querySelectorAll("li").forEach((li) => {
      const on = () => !!li.querySelector(".ev-hl");
      const b = document.createElement("button");
      b.type = "button"; b.className = "ev-btn";
      const label = () => { b.textContent = on() ? "Remove highlight" : "Highlight"; };
      label();
      b.addEventListener("click", async () => {
        const want = !on();
        const r = await fetch("/admin/api/events/highlight", { method: "POST", headers: { "content-type": "application/json", "X-Admin": "1" }, body: JSON.stringify({ campaignId: Number(list.dataset.eid), writingId: Number(li.dataset.wid), on: want }) });
        if (!r.ok) return;
        const span = li.firstElementChild;
        if (want) { const h = document.createElement("span"); h.className = "ev-hl"; h.textContent = "Highlighted"; span.append(" ", h); } else li.querySelector(".ev-hl").remove();
        label();
      });
      li.append(b);
    });
  }).catch(() => {});
})();
