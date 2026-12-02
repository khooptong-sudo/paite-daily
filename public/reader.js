// The book reader (/books/<slug>, plans/books.md): the real printed pages on paper with a page-turn.
// A computer shows a spread (two printed pages), a phone one page. A PDF whose pages are already
// spreads (landscape) is shown whole on a computer and cut in half on a phone.
// Pages are shown from pictures made when the book was added (/books/<slug>/page/<n>), so a page
// comes up at once. A page without a picture is drawn from the PDF by pdf.js, which is loaded only then.

const root = document.getElementById("reader");
const B = JSON.parse(root.dataset.book);
const stage = root.querySelector(".rd-stage"), bookEl = root.querySelector(".rd-book");
const L = root.querySelector(".rd-l"), R = root.querySelector(".rd-r");
const slider = root.querySelector(".rd-slider"), where = root.querySelector(".rd-where"), wait = root.querySelector(".rd-wait");
const fullBtn = root.querySelector(".rd-full");
const KEY = `book:${B.slug}`;
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

// pdf.js and the PDF, opened only when a page has no picture.
const PDFJS = "/vendor/pdfjs-6.5.438/";
let docP = null;
function pdfDoc() {
  if (!docP) docP = import(`${PDFJS}pdf.min.mjs`).then((pdfjs) => {
    pdfjs.GlobalWorkerOptions.workerSrc = `${PDFJS}pdf.worker.min.mjs`;
    return pdfjs.getDocument({
      url: B.file, disableAutoFetch: true, disableStream: true, rangeChunkSize: 1 << 20,
      cMapUrl: `${PDFJS}cmaps/`, cMapPacked: true, standardFontDataUrl: `${PDFJS}standard_fonts/`, wasmUrl: `${PDFJS}wasm/`, iccUrl: `${PDFJS}iccs/`,
    }).promise;
  });
  return docP;
}

// Printed pages: a spread PDF page holds two (left half, right half).
const spreads = !!B.spreads;
const printed = spreads ? B.pages * 2 : B.pages;
const aspect = spreads ? (B.w / 2) / B.h : B.w / B.h; // one printed page
const pdfNo = (p) => (spreads ? Math.ceil(p / 2) : p);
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

// A page: its picture when there is one (any size: it scales), else a canvas drawn from the PDF.
const noPic = new Set();
const cache = new Map();
function remember(k, v) { cache.set(k, v); while (cache.size > 24) cache.delete(cache.keys().next().value); return v; }
function picture(p) {
  const n = pdfNo(p);
  if (!B.pic || noPic.has(n)) return Promise.reject(new Error("no picture"));
  const box = document.createElement("div");
  box.className = `rd-page rd-pic${spreads ? (p % 2 ? " sl" : " sr") : ""}`;
  const img = new Image();
  img.alt = ""; img.decoding = "async"; img.draggable = false;
  img.src = B.pic + n;
  box.append(img);
  return img.decode().then(() => box, (e) => { noPic.add(n); throw e; });
}
async function canvas(p, cssH) {
  const doc = await pdfDoc();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const page = await doc.getPage(pdfNo(p));
  const base = page.getViewport({ scale: 1 });
  const vp = page.getViewport({ scale: (cssH * dpr) / base.height });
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
  return c;
}
function draw(p, cssH) {
  const kp = `p${p}`;
  if (cache.has(kp)) return cache.get(kp);
  const kc = `${p}@${Math.round(cssH)}`;
  if (cache.has(kc)) return cache.get(kc);
  // A picture fits any size, so it is kept by page; a canvas only fits the size it was drawn at.
  const made = picture(p).catch(() => { cache.delete(kp); return remember(kc, canvas(p, cssH)); });
  remember(kp, made);
  made.catch(() => { cache.delete(kp); cache.delete(kc); });
  return made;
}
// A copy of a page for the turning leaf (a canvas copies its drawing; a picture is already loaded).
function clone(el) {
  const n = el.cloneNode(true);
  if (el instanceof HTMLCanvasElement) n.getContext("2d").drawImage(el, 0, 0);
  return n;
}

// Size the book to the stage.
let pageH = 600, pageW = 400;
function measure() {
  wide = stage.clientWidth >= 860;
  const full = root.classList.contains("rd-fp");
  const maxW = stage.clientWidth - (full ? 8 : 24);
  const maxH = full ? Math.max(240, stage.clientHeight - 8) : Math.max(320, window.innerHeight - stage.getBoundingClientRect().top - 120);
  const perW = wide ? maxW / 2 : maxW;
  pageH = Math.floor(Math.min(maxH, perW / aspect));
  pageW = Math.floor(pageH * aspect);
  bookEl.style.setProperty("--pw", `${pageW}px`);
  bookEl.style.setProperty("--ph", `${pageH}px`);
  bookEl.classList.toggle("wide", wide);
}
const label = (v) => v.filter(Boolean).join("–");
async function fill(leaf, p) {
  const el = p ? await draw(p, pageH) : null;
  leaf.classList.toggle("empty", !p);
  if (el) leaf.replaceChildren(el.isConnected && el.parentNode !== leaf ? clone(el) : el); else leaf.replaceChildren();
}
let showing = 0;
async function show(i) {
  const me = ++showing;
  at = Math.max(0, Math.min(V.length - 1, i));
  const v = V[at];
  slider.max = String(V.length); slider.value = String(at + 1);
  where.textContent = `Page ${label(v)} of ${printed}`;
  try { localStorage.setItem(KEY, String(v.find(Boolean))); } catch { /* storage blocked */ }
  try {
    if (wide) await Promise.all([fill(L, v[0]), fill(R, v[1])]);
    else { L.replaceChildren(); L.classList.add("empty"); await fill(R, v[0]); }
  } catch {
    if (me === showing) wait.textContent = "This page could not be opened. Please reload the page.";
    return;
  }
  if (me !== showing) return;
  wait.hidden = true;
  // Get the pages around this one ready: two views ahead, one behind.
  for (const j of [at + 1, at + 2, at - 1]) if (V[j]) V[j].forEach((p) => p && draw(p, pageH).catch(() => {}));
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
  } catch { /* the page shows its own message */ } finally { busy = false; }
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
  if (e.key === "Escape" && root.classList.contains("rd-fp") && !document.fullscreenElement) setFull(false);
  if ((e.key === "f" || e.key === "F") && !e.ctrlKey && !e.metaKey && !e.altKey) setFull(!root.classList.contains("rd-fp"));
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

// Full page: the book fills the whole window (and the whole screen where the browser allows it).
// Phones without the Fullscreen API (iPhone) still get the whole window.
function setFull(on) {
  if (root.classList.contains("rd-fp") === on) return;
  root.classList.toggle("rd-fp", on);
  document.documentElement.classList.toggle("rd-lock", on);
  fullBtn.setAttribute("aria-pressed", String(on));
  fullBtn.setAttribute("aria-label", on ? "Leave full page" : "Full page");
  fullBtn.title = on ? "Leave full page (Esc)" : "Full page (F)";
  if (on && !document.fullscreenElement && root.requestFullscreen) root.requestFullscreen({ navigationUI: "hide" }).catch(() => {});
  if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  relayout();
}
fullBtn.addEventListener("click", () => setFull(!root.classList.contains("rd-fp")));
document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement) setFull(false); else relayout(); });

const current = () => (V[at] || []).find(Boolean) || 1;
function layout(keepPage) {
  const was = wide;
  measure();
  V = views();
  // Pictures fit any size; only canvases drawn at the old size, or all pages when spreads change, are dropped.
  for (const k of [...cache.keys()]) if (k.includes("@") || was !== wide) cache.delete(k);
  show(viewOf(keepPage));
}
let resizeT = 0;
function relayout() { clearTimeout(resizeT); const p = current(); resizeT = setTimeout(() => layout(p), 60); }
window.addEventListener("resize", () => { clearTimeout(resizeT); const p = current(); resizeT = setTimeout(() => layout(p), 200); });

let start = 1;
try { start = Number(localStorage.getItem(KEY)) || 1; } catch { /* storage blocked */ }
// With no pictures, start loading pdf.js now so the first page is not kept waiting.
if (!B.pic) pdfDoc().catch(() => { wait.textContent = "The book could not be opened. Please reload the page."; });
layout(Math.min(Math.max(1, start), printed));
