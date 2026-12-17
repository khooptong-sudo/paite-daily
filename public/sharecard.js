// Share cards: draws a 1080 x 1350 picture of one item on a canvas and shares it (Web Share files), else downloads the PNG.
// window.pdShareCard.share(kind, item, date) -> status text. Text is drawn with fillText only.
(() => {
  const W = 1080, H = 1350, BAND = 92, PAD = BAND + 72, RPAD = 80, MAXW = W - PAD - RPAD;
  // Puandum colours, as in public/mypuan.js.
  const STRIPES = ["#d71920", "#000000", "#f6ff00", "#000000", "#00a651", "#000000"];
  const LABELS = { word: "Word of the Day", saying: "Pau Upa", sentence: "Sentence of the Day", tip: "Laigelhdan", event: "Event" };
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
  // Largest size from start (128; 180 for a single word) down to 48 that fits in 5 lines.
  function fit(g, text, family, max, start = 128) {
    let size = start, lines;
    const words = text.split(/\s+/).filter(Boolean);
    for (; size >= 48; size -= 4) {
      g.font = `400 ${size}px ${family}`; lines = wrap(g, text, max);
      // Never split a word across lines while a smaller size can keep it whole.
      if (lines.length <= 5 && words.every((w) => g.measureText(w).width <= max)) break;
    }
    return { size, lines: lines.slice(0, 5) };
  }
  // The woven Puandum band (public/puandum-band.png, 92 px wide, repeats vertically); loaded once, null if it fails.
  let bandImg;
  const loadBand = () => bandImg || (bandImg = new Promise((res) => {
    const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = "/puandum-band.png";
  }));
  // "2026-12-08" -> "8 December 2026" (anything else is drawn as given).
  const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const longDate = (d) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d || ""); return m ? `${+m[3]} ${MONTHS[+m[2] - 1]} ${m[1]}` : d || ""; };

  async function draw(kind, item, date) {
    const f = fonts();
    await Promise.all([document.fonts.load(`400 48px ${f.display}`), document.fonts.load(`400 32px ${f.body}`), document.fonts.load(`700 32px ${f.body}`)]).catch(() => {});
    const bi = await loadBand();
    const k = document.createElement("canvas"); k.width = W; k.height = H;
    const g = k.getContext("2d");
    g.fillStyle = "#f5f1e8"; g.fillRect(0, 0, W, H);
    if (bi) { g.fillStyle = g.createPattern(bi, "repeat-y"); g.fillRect(0, 0, bi.width, H); } else {
      STRIPES.forEach((c, i) => { g.fillStyle = c; g.fillRect(i * 10, 0, 10, H); });
    }
    g.textAlign = "left"; g.textBaseline = "alphabetic";
    // Top row: label left, date right, one baseline.
    g.fillStyle = "#5d6066"; g.font = `700 30px ${f.body}`;
    if ("letterSpacing" in g) g.letterSpacing = "3px";
    g.fillText((LABELS[kind] || "").toUpperCase(), PAD, 110, MAXW * 0.6);
    if ("letterSpacing" in g) g.letterSpacing = "0px";
    g.font = `400 30px ${f.body}`; g.textAlign = "right"; g.fillText(longDate(date), W - RPAD, 110, MAXW * 0.4); g.textAlign = "left";
    // Footer: hairline, then brand left and address right on one baseline.
    const fy = H - 64, ruleY = fy - 46 - 30;
    g.fillStyle = "#d9d4c7"; g.fillRect(PAD, ruleY, MAXW, 2);
    g.fillStyle = "#111"; g.font = `400 46px ${f.display}`; g.fillText("Paite Daily", PAD, fy);
    g.fillStyle = "#5d6066"; g.font = `400 30px ${f.body}`; g.textAlign = "right";
    g.fillText(item.site || "paite.lamkalabs.com/daily", W - RPAD, fy, MAXW - 300); g.textAlign = "left";
    // Text block: measure, then centre (40% / 60%) between the top row and the rule.
    const { size, lines } = fit(g, item.paite || "", f.display, MAXW, (item.paite || "").length <= 14 ? 190 : (item.paite || "").length <= 44 ? 156 : 128);
    // A word card has little text: draw its English and example larger so the card is not half empty.
    const big = kind === "word" || lines.length <= 3, EN = big ? 58 : 48, ENL = big ? 70 : 58, EXP = big ? 48 : 40, EXPL = big ? 62 : 52, EXE = big ? 38 : 32, EXEL = big ? 50 : 42;
    const lh = Math.round(size * 1.12);
    g.font = `400 ${EN}px ${f.body}`;
    const en = wrap(g, item.english || "", MAXW).slice(0, 4);
    const ex = kind === "word" && item.example && item.example.paite && item.example.paite.length <= 90 ? item.example : null;
    g.font = `400 ${EXP}px ${f.display}`; const exP = ex ? wrap(g, ex.paite, MAXW).slice(0, 2) : [];
    g.font = `400 ${EXE}px ${f.body}`; const exE = ex ? wrap(g, ex.english || "", MAXW).slice(0, 2) : [];
    const ty = kind === "word" && item.type;
    const h = lines.length * lh + 28 + en.length * ENL + (ty ? 14 + 48 : 0) + (ex ? 36 + exP.length * EXPL + exE.length * EXEL : 0);
    const top = 110 + 40, space = ruleY - 40 - top;
    let y = top + Math.max(0, (space - h) * 0.45) + size * 0.85;
    g.fillStyle = "#111"; g.font = `400 ${size}px ${f.display}`;
    for (const l of lines) { g.fillText(l, PAD, y); y += lh; }
    y += size * 0.2 + 66 - lh;
    g.fillStyle = "#5d6066"; g.font = `400 ${EN}px ${f.body}`;
    for (const l of en) { g.fillText(l, PAD, y); y += ENL; }
    if (ty) { y += 14 - 10; g.font = `italic 400 ${big ? 42 : 36}px ${f.body}`; g.fillText(item.type, PAD, y); y += 48; }
    if (ex) {
      y += 36 - 10; g.fillStyle = "#111"; g.font = `400 ${EXP}px ${f.display}`;
      for (const l of exP) { g.fillText(l, PAD, y); y += EXPL; }
      g.fillStyle = "#5d6066"; g.font = `400 ${EXE}px ${f.body}`;
      for (const l of exE) { g.fillText(l, PAD, y); y += EXEL; }
    }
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
