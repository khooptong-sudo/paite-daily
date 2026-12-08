// Share cards: draws a 1080 x 1350 picture of one item on a canvas and shares it (Web Share files), else downloads the PNG.
// window.pdShareCard.share(kind, item, date) -> status text. Text is drawn with fillText only.
(() => {
  const W = 1080, H = 1350, PAD = 110, MAXW = W - PAD * 2;
  // Puandum colours, as in public/mypuan.js.
  const STRIPES = ["#d71920", "#000000", "#f6ff00", "#000000", "#00a651", "#000000"];
  const LABELS = { word: "Word of the Day", saying: "Pau Upa", sentence: "Sentence of the Day", event: "Event" };
  const SITE = "https://paite.lamkalabs.com/daily";
  const fonts = () => {
    const css = getComputedStyle(document.documentElement);
    return { display: css.getPropertyValue("--display") || "Georgia, serif", body: css.getPropertyValue("--body") || "system-ui, sans-serif" };
  };
  // Break text into lines no wider than MAXW; a single word wider than that is split by letters.
  function wrap(g, text, max) {
    const lines = [];
    let line = "";
    for (const word of text.split(/\s+/).filter(Boolean)) {
      let w = word;
      while (g.measureText(w).width > max) {
        let i = w.length - 1;
        while (i > 1 && g.measureText(w.slice(0, i)).width > max) i--;
        if (line) { lines.push(line); line = ""; }
        lines.push(w.slice(0, i)); w = w.slice(i);
      }
      const t = line ? line + " " + w : w;
      if (line && g.measureText(t).width > max) { lines.push(line); line = w; } else line = t;
    }
    if (line) lines.push(line);
    return lines;
  }
  // Largest size from 96 down to 40 that fits in 6 lines.
  function fit(g, text, family) {
    let size = 96, lines;
    for (; size >= 40; size -= 4) { g.font = `400 ${size}px ${family}`; lines = wrap(g, text, MAXW); if (lines.length <= 6) break; }
    return { size, lines: lines.slice(0, 6) };
  }
  // "2026-12-08" -> "8 December 2026" (anything else is drawn as given).
  const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const longDate = (d) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d || ""); return m ? `${+m[3]} ${MONTHS[+m[2] - 1]} ${m[1]}` : d || ""; };

  async function draw(kind, item, date) {
    const f = fonts();
    await Promise.all([document.fonts.load(`400 48px ${f.display}`), document.fonts.load(`400 32px ${f.body}`), document.fonts.load(`700 32px ${f.body}`)]).catch(() => {});
    const k = document.createElement("canvas"); k.width = W; k.height = H;
    const g = k.getContext("2d");
    g.fillStyle = "#f5f1e8"; g.fillRect(0, 0, W, H);
    const band = 10;
    STRIPES.forEach((c, i) => { g.fillStyle = c; g.fillRect(i * band, 0, band, H); });
    g.textAlign = "left"; g.textBaseline = "alphabetic";
    g.fillStyle = "#5d6066"; g.font = `700 34px ${f.body}`;
    g.fillText((LABELS[kind] || "").toUpperCase(), PAD, 140, MAXW);
    g.font = `400 32px ${f.body}`; g.fillText(longDate(date), PAD, 190, MAXW);
    const { size, lines } = fit(g, item.paite || "", f.display);
    const lh = Math.round(size * 1.2);
    g.fillStyle = "#111"; g.font = `400 ${size}px ${f.display}`;
    let y = 330;
    for (const l of lines) { g.fillText(l, PAD, y); y += lh; }
    y += 20;
    g.fillStyle = "#5d6066"; g.font = `400 46px ${f.body}`;
    for (const l of wrap(g, item.english || "", MAXW).slice(0, 5)) { g.fillText(l, PAD, y); y += 62; }
    if (kind === "word") {
      if (item.type) { y += 10; g.font = `italic 400 38px ${f.body}`; g.fillText(item.type, PAD, y); y += 60; }
      const ex = item.example;
      if (ex && ex.paite && ex.paite.length <= 90) {
        y += 20; g.fillStyle = "#111"; g.font = `400 40px ${f.display}`;
        for (const l of wrap(g, ex.paite, MAXW).slice(0, 2)) { g.fillText(l, PAD, y); y += 54; }
        g.fillStyle = "#5d6066"; g.font = `400 34px ${f.body}`;
        for (const l of wrap(g, ex.english || "", MAXW).slice(0, 2)) { g.fillText(l, PAD, y); y += 46; }
      }
    }
    g.fillStyle = "#111"; g.font = `400 52px ${f.display}`; g.fillText("Paite Daily", PAD, H - 130, MAXW);
    g.fillStyle = "#5d6066"; g.font = `400 34px ${f.body}`; g.fillText(item.site || "paite.lamkalabs.com/daily", PAD, H - 78, MAXW);
    return new Promise((r) => k.toBlob(r, "image/png"));
  }
  async function share(kind, item, date) {
    const blob = await draw(kind, item, date);
    if (!blob) return "Could not make the picture.";
    const file = new File([blob], `paite-${kind}-${item.slug || date}.png`, { type: "image/png" });
    const text = `${item.paite} — ${item.english}\n${item.url || SITE}`;
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], text }); if (window.pdTrack) window.pdTrack("share"); return ""; } catch (e) { return e && e.name === "AbortError" ? "" : "Could not share the picture."; }
    }
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = file.name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    let copied = false;
    try { await navigator.clipboard.writeText(text); copied = true; } catch (e) { /* no clipboard */ }
    if (window.pdTrack) window.pdTrack("share");
    return copied ? "Picture saved. Text copied." : "Picture saved.";
  }
  window.pdShareCard = { share };
})();
