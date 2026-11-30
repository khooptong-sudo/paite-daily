// The book reader (/books/<slug>, plans/books.md): the real printed pages, drawn by pdf.js from the
// PDF, on paper with a page-turn. A computer shows a spread (two printed pages), a phone one page.
// A PDF whose pages are already spreads (landscape) is shown whole on a computer and cut in half on a
// phone. Only the pages near the one being read are fetched (byte ranges) and drawn.
import * as pdfjs from "/vendor/pdfjs-6.5.438/pdf.min.mjs";

pdfjs.GlobalWorkerOptions.workerSrc = "/vendor/pdfjs-6.5.438/pdf.worker.min.mjs";
const root = document.getElementById("reader");
const B = JSON.parse(root.dataset.book);
const stage = root.querySelector(".rd-stage"), bookEl = root.querySelector(".rd-book");
const L = root.querySelector(".rd-l"), R = root.querySelector(".rd-r");
const slider = root.querySelector(".rd-slider"), where = root.querySelector(".rd-where"), wait = root.querySelector(".rd-wait");
const KEY = `book:${B.slug}`;
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

const doc = await pdfjs.getDocument({
  url: B.file, disableAutoFetch: true, disableStream: true, rangeChunkSize: 1 << 20,
  cMapUrl: "/vendor/pdfjs-6.5.438/cmaps/", cMapPacked: true, standardFontDataUrl: "/vendor/pdfjs-6.5.438/standard_fonts/", wasmUrl: "/vendor/pdfjs-6.5.438/wasm/", iccUrl: "/vendor/pdfjs-6.5.438/iccs/",
}).promise.catch(() => null);
if (!doc) { wait.textContent = "The book could not be opened. Please reload the page."; throw new Error("pdf"); }

// Printed pages: a spread PDF page holds two (left half, right half).
const spreads = !!B.spreads;
const printed = spreads ? doc.numPages * 2 : doc.numPages;
const aspect = spreads ? (B.w / 2) / B.h : B.w / B.h; // one printed page
let wide = false;
// A "view" is what is on screen: on a computer, a spread [left, right]; on a phone, one page.
// Printed pages are numbered from 1. In spread view of a single-page PDF, page 1 (the cover) sits alone on the right.
function views() {
  const out = [];
  if (!wide) { for (let p = 1; p <= printed; p++) out.push([p]); return out; }
  if (spreads) { for (let p = 1; p <= printed; p += 2) out.push([p, p + 1]); return out; }
  out.push([null, 1]);
  for (let p = 2; p <= printed; p += 2) out.push([p, p + 1 <= printed ? p + 1 : null]);
  return out;
}
let V = [], at = 0;

// Drawing: one canvas per printed page, kept for the last few pages read.
const cache = new Map();
async function draw(p, cssH) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const k = `${p}@${Math.round(cssH * dpr)}`;
  if (cache.has(k)) { const c = cache.get(k); cache.delete(k); cache.set(k, c); return c; }
  const pdfNo = spreads ? Math.ceil(p / 2) : p;
  const page = await doc.getPage(pdfNo);
  const base = page.getViewport({ scale: 1 });
  const scale = (cssH * dpr) / base.height;
  const vp = page.getViewport({ scale });
  const full = document.createElement("canvas");
  full.width = Math.ceil(vp.width); full.height = Math.ceil(vp.height);
  await page.render({ canvas: full, canvasContext: full.getContext("2d"), viewport: vp }).promise;
  let c = full;
  if (spreads) {
    c = document.createElement("canvas");
    c.width = Math.ceil(full.width / 2); c.height = full.height;
    c.getContext("2d").drawImage(full, p % 2 ? 0 : full.width - c.width, 0, c.width, c.height, 0, 0, c.width, c.height);
  }
  c.className = "rd-page";
  cache.set(k, c);
  while (cache.size > 14) cache.delete(cache.keys().next().value);
  return c;
}
const clone = (c) => { const n = document.createElement("canvas"); n.width = c.width; n.height = c.height; n.getContext("2d").drawImage(c, 0, 0); n.className = "rd-page"; return n; };

// Size the book to the stage.
let pageH = 600, pageW = 400;
function measure() {
  wide = stage.clientWidth >= 860;
  const maxW = stage.clientWidth - 24, maxH = Math.max(320, window.innerHeight - stage.getBoundingClientRect().top - 120);
  const perW = wide ? maxW / 2 : maxW;
  pageH = Math.floor(Math.min(maxH, perW / aspect));
  pageW = Math.floor(pageH * aspect);
  bookEl.style.setProperty("--pw", `${pageW}px`);
  bookEl.style.setProperty("--ph", `${pageH}px`);
  bookEl.classList.toggle("wide", wide);
}
const label = (v) => v.filter(Boolean).join("–");
async function fill(leaf, p) {
  leaf.replaceChildren();
  leaf.classList.toggle("empty", !p);
  if (p) leaf.append(await draw(p, pageH));
}
async function show(i) {
  at = Math.max(0, Math.min(V.length - 1, i));
  const v = V[at];
  if (wide) { await Promise.all([fill(L, v[0]), fill(R, v[1])]); }
  else { L.replaceChildren(); L.classList.add("empty"); await fill(R, v[0]); }
  wait.hidden = true;
  slider.max = String(V.length); slider.value = String(at + 1);
  where.textContent = `Page ${label(v)} of ${printed}`;
  try { localStorage.setItem(KEY, String(v.find(Boolean))); } catch { /* storage blocked */ }
  // Draw the next and previous views ahead of time.
  for (const j of [at + 1, at - 1]) if (V[j]) V[j].forEach((p) => p && draw(p, pageH).catch(() => {}));
}
function viewOf(p) { const i = V.findIndex((v) => v.includes(p)); return i < 0 ? 0 : i; }

// The page-turn: a leaf that carries the old page on its face and the new one on its back.
let busy = false;
async function turn(dir) {
  const to = at + dir;
  if (busy || to < 0 || to >= V.length) return;
  if (reduce) return show(to);
  busy = true;
  const next = V[to];
  try {
    if (wide) {
      const fwd = dir > 0;
      const face = fwd ? R.firstChild : L.firstChild;
      const backP = fwd ? next[0] : next[1];
      const back = backP ? clone(await draw(backP, pageH)) : null;
      // Under the leaf: the far side of the new spread is already in place.
      if (fwd) await fill(R, next[1]); else await fill(L, next[0]);
      const leaf = document.createElement("div");
      leaf.className = `rd-turn ${fwd ? "fwd" : "back"}`;
      const front = document.createElement("div"); front.className = "rd-face front";
      const rear = document.createElement("div"); rear.className = "rd-face rear";
      if (face) front.append(clone(face));
      if (back) rear.append(back);
      leaf.append(front, rear);
      bookEl.append(leaf);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      leaf.classList.add("go");
      await new Promise((r) => setTimeout(r, 620));
      await show(to);
      leaf.remove();
    } else {
      R.classList.add(dir > 0 ? "out-l" : "out-r");
      await new Promise((r) => setTimeout(r, 220));
      R.classList.remove("out-l", "out-r");
      await show(to);
      R.classList.add(dir > 0 ? "in-r" : "in-l");
      await new Promise((r) => setTimeout(r, 240));
      R.classList.remove("in-r", "in-l");
    }
  } finally { busy = false; }
}

// Controls: buttons, keys, slider, tapping the page edges, swiping.
root.querySelector(".rd-prev").addEventListener("click", () => turn(-1));
root.querySelector(".rd-next").addEventListener("click", () => turn(1));
slider.addEventListener("change", () => show(Number(slider.value) - 1));
slider.addEventListener("input", () => { where.textContent = `Page ${label(V[Number(slider.value) - 1])} of ${printed}`; });
document.addEventListener("keydown", (e) => {
  if (e.target.closest && e.target.closest("input, textarea, select")) return;
  if (e.key === "ArrowRight" || e.key === "PageDown") { e.preventDefault(); turn(1); }
  if (e.key === "ArrowLeft" || e.key === "PageUp") { e.preventDefault(); turn(-1); }
  if (e.key === "Home") show(0);
  if (e.key === "End") show(V.length - 1);
});
// A tap on the right half turns forward, on the left half back; a swipe turns the way it goes.
let sx = null, swiped = false;
bookEl.addEventListener("pointerdown", (e) => { sx = e.clientX; swiped = false; });
bookEl.addEventListener("pointerup", (e) => { if (sx !== null && Math.abs(e.clientX - sx) > 50) { swiped = true; turn(e.clientX < sx ? 1 : -1); } sx = null; });
bookEl.addEventListener("click", (e) => {
  if (swiped) { swiped = false; return; }
  const r = bookEl.getBoundingClientRect();
  turn(e.clientX - r.left > r.width / 2 ? 1 : -1);
});
root.querySelector(".rd-full").addEventListener("click", () => {
  if (document.fullscreenElement) document.exitFullscreen(); else root.requestFullscreen?.().catch(() => {});
});

let resizeT = 0;
function layout(keepPage) {
  measure();
  V = views();
  cache.clear();
  show(viewOf(keepPage));
}
window.addEventListener("resize", () => {
  clearTimeout(resizeT);
  const p = (V[at] || []).find(Boolean) || 1;
  resizeT = setTimeout(() => layout(p), 200);
});
document.addEventListener("fullscreenchange", () => layout((V[at] || []).find(Boolean) || 1));

let start = 1;
try { start = Number(localStorage.getItem(KEY)) || 1; } catch { /* storage blocked */ }
layout(Math.min(Math.max(1, start), printed));
