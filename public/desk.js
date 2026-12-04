// Wide screens only (1024px and up): fills the front page's Laikung Pa'n band and the reading page's
// contents list. Phones never run any of it, so they make no extra request.
(() => {
  if (!matchMedia("(min-width: 1024px)").matches) return;
  const el = (tag, attrs, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) if (v != null) n.setAttribute(k, v);
    for (const k of kids) if (k != null) n.append(k);
    return n;
  };
  const initials = (name) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");
  const avatar = (name, src) => src ? el("img", { class: "lp-av", src, alt: "", width: "40", height: "40", loading: "lazy" }) : el("span", { class: "lp-av", "aria-hidden": "true" }, initials(name));
  const date = (d) => { try { return new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }); } catch { return d; } };
  const reads = (n) => `${n} ${n === 1 ? "read" : "reads"}`;

  // Front page: the sentence column and the rail are two real columns, so a long rail never opens a
  // gap under the sentence. Moving the nodes keeps their listeners; phones never get here.
  const tcard = document.querySelector("main > .tcard");
  if (tcard) {
    const main = tcard.parentElement;
    const left = el("div", { class: "dt-left" }), rail = el("div", { class: "dt-rail" });
    main.insertBefore(left, tcard);
    left.after(rail);
    for (const id of ["feedback", "yourwork"]) { const n = document.getElementById(id); if (n) left.append(n); }
    left.prepend(tcard);
    for (const id of ["goal", "cotd", "wotd", "whatsnew", "chat", "hear"]) { const n = document.getElementById(id); if (n) rail.append(n); }
    // Zozam AI starts open on a computer, so the rail runs the length of the sentence column.
    const chatBox = document.getElementById("chat-box");
    if (chatBox && !location.hash) chatBox.open = true;
    // The four task cards are tiles on a computer: one opens across the row; opening another closes it.
    const boxes = [...document.querySelectorAll(".more-ways details.more-box")];
    for (const d of boxes) d.addEventListener("toggle", () => {
      if (!d.open) return;
      for (const o of boxes) if (o !== d) o.open = false;
      d.closest(".card")?.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    });
  }

  // Front page: the newest piece as the lead, Panlate beside it, the next pieces under Panlate.
  const band = document.getElementById("lp-band");
  if (band) {
    fetch("/api/writings/latest").then((r) => (r.ok ? r.json() : null)).then((d) => {
      if (!d || !Array.isArray(d.pieces) || !d.pieces.length) return;
      const [lead, ...rest] = d.pieces;
      const href = `/writings/${lead.slug}`;
      document.getElementById("lp-lead").replaceChildren(
        el("div", { class: "lp-meta" }, el("b", null, lead.kind), el("span", { "aria-hidden": "true" }, "·"), el("span", null, date(lead.date))),
        el("h3", null, el("a", { href }, lead.title)),
        el("p", { class: "lp-ex" }, lead.excerpt),
        el("div", { class: "lp-by" }, avatar(lead.writer, lead.avatar), el("span", null, el("b", null, lead.writer), reads(lead.reads)), el("a", { class: "dt-link", href }, "Read →")),
      );
      document.getElementById("lp-people").replaceChildren(...(d.people || []).map((p) =>
        el("li", null, el("a", { href: p.href }, avatar(p.name, p.avatar), el("span", null, el("b", null, p.name), p.line)))));
      document.getElementById("lp-more").replaceChildren(...rest.map((c) =>
        el("li", null, el("a", { href: `/writings/${c.slug}` }, c.title, el("small", null, `${c.kind} · ${c.writer}`)))));
      band.hidden = false;
    }).catch(() => {});
  }

  // Reading page: a contents list from the piece's own headings; marks the one being read.
  const toc = document.querySelector(".wtoc");
  const body = document.querySelector(".wpiece .wbody");
  if (toc && body) {
    // Pieces are written with WhatsApp markers, so a part title is usually a short line in capitals
    // or a line that is all bold, not a real heading.
    const isTitle = (p) => {
      const t = p.textContent.trim();
      if (!t || t.length > 120) return false;
      const bold = p.childNodes.length === 1 && /^(B|STRONG)$/.test(p.firstChild.nodeName);
      return bold || (/[A-Z]{3}/.test(t) && t === t.toUpperCase());
    };
    const real = [...body.querySelectorAll("h2, h3")];
    const hs = real.length >= 2 ? real : [...body.querySelectorAll("p")].filter(isTitle);
    if (hs.length < 2) return;
    const links = hs.map((h, i) => {
      if (!h.id) h.id = `part-${i + 1}`;
      return el("a", { href: `#${h.id}` }, h.textContent.trim());
    });
    toc.append(...links);
    toc.hidden = false;
    const io = new IntersectionObserver((es) => {
      for (const e of es) if (e.isIntersecting) for (const a of links) a.toggleAttribute("aria-current", a.getAttribute("href") === `#${e.target.id}`);
    }, { rootMargin: "-90px 0px -70% 0px" });
    hs.forEach((h) => io.observe(h));
  }
})();
