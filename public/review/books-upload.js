// Add a Book (PDF) on /review/wiki (plans/books.md). The browser reads the PDF with pdf.js: page count,
// page shape, typed text. The PDF goes up in 20 MB parts; typed text goes in page by page; a scanned
// book is read page by page by the site's AI (a picture of each page). The book's wiki source then waits
// for a second reviewer like any other; the book is readable on /books/<slug> once that is approved.
import * as pdfjs from "/vendor/pdfjs-6.5.438/pdf.min.mjs";

pdfjs.GlobalWorkerOptions.workerSrc = "/vendor/pdfjs-6.5.438/pdf.worker.min.mjs";
const API = "/review/api/books";
const OPTS = { cMapUrl: "/vendor/pdfjs-6.5.438/cmaps/", cMapPacked: true, standardFontDataUrl: "/vendor/pdfjs-6.5.438/standard_fonts/", wasmUrl: "/vendor/pdfjs-6.5.438/wasm/", iccUrl: "/vendor/pdfjs-6.5.438/iccs/", };
const el = (tag, props, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "text") n.textContent = v; else if (k === "on") for (const [e, f] of Object.entries(v)) n.addEventListener(e, f); else n.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids) if (k != null) n.append(k);
  return n;
};
async function api(path, body, raw) {
  const init = raw ? { method: "PUT", body: raw } : body !== undefined ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {};
  const r = await fetch(API + path, init);
  let data = {}, text = "";
  try { text = await r.text(); data = JSON.parse(text); } catch { /* not JSON: keep a little of what came back, to tell what refused it */ if (!r.ok) data = { error: `Error ${r.status}${text ? `: ${text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 160)}` : ""}` }; }
  return { ok: r.ok, status: r.status, data };
}
const words = { no_ai: "No AI is set up. Add a Claude key in Settings first.", ai_failed: "The AI could not read this page. Try again.", not_pdf: "That file is not a PDF.", too_large: "A part was too large.", source_decided: "The book's source was already approved or rejected, so no more text can be added.", bad_request: "Something in the form is missing or wrong." };
const say = (r) => words[r.data.error] || r.data.error || `Error ${r.status}`;
const toB64 = (blob) => new Promise((res) => { const f = new FileReader(); f.onload = () => res(String(f.result).split(",")[1]); f.readAsDataURL(blob); });

async function pageText(doc, n) {
  const c = await (await doc.getPage(n)).getTextContent();
  let out = "";
  for (const it of c.items) { out += it.str; out += it.hasEOL ? "\n" : (it.str && !it.str.endsWith(" ") ? " " : ""); }
  return out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
async function pageJpeg(doc, n, width) {
  const page = await doc.getPage(n);
  const base = page.getViewport({ scale: 1 });
  const vp = page.getViewport({ scale: width / base.width });
  const c = document.createElement("canvas");
  c.width = Math.round(vp.width); c.height = Math.round(vp.height);
  await page.render({ canvas: c, canvasContext: c.getContext("2d"), viewport: vp }).promise;
  return await new Promise((r) => c.toBlob(r, "image/jpeg", 0.82));
}
/** The picture of one PDF page for the reader: 1600 pixels tall (sharp on a phone held close, light to send). */
async function pageWebp(doc, n, tall = 1600) {
  const page = await doc.getPage(n);
  const base = page.getViewport({ scale: 1 });
  const vp = page.getViewport({ scale: tall / base.height });
  const c = document.createElement("canvas");
  c.width = Math.round(vp.width); c.height = Math.round(vp.height);
  const g = c.getContext("2d");
  g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
  await page.render({ canvas: c, canvasContext: g, viewport: vp }).promise;
  let blob = await new Promise((r) => c.toBlob(r, "image/webp", 0.8));
  if (blob && blob.size > 2.8 * 1048576) blob = await new Promise((r) => c.toBlob(r, "image/webp", 0.6));
  page.cleanup();
  return blob && blob.type === "image/webp" ? blob : null;
}
/** Make the reader's page pictures, skipping pages that have one. Returns true when every page has one. */
async function makePictures(id, doc, status, bar, isRunning = () => true, onCount = () => {}) {
  const st = await api(`/pictures?id=${id}`);
  if (!st.ok) { status.textContent = say(st); return false; }
  const pages = st.data.pages, have = new Set(st.data.have);
  for (let n = 1; n <= pages && isRunning(); n++) {
    if (have.has(n)) continue;
    status.textContent = `Making page pictures · page ${n} of ${pages} · ${Math.round((have.size / pages) * 100)}%`;
    let r = null;
    for (let tries = 0; tries < 3 && !(r && r.ok); tries++) {
      try { const pic = await pageWebp(doc, n); r = pic ? await api(`/picture?id=${id}&n=${n}`, undefined, pic) : { ok: false, status: 0, data: { error: "This browser cannot make WebP pictures. Use Chrome, Edge or Firefox." } }; }
      catch { r = { ok: false, status: 0, data: { error: "page could not be drawn" } }; }
      if (r.data.error && r.status === 0) break;
    }
    if (!r.ok) { status.textContent = `Pictures stopped at page ${n}: ${say(r)}`; return false; }
    have.add(n);
    onCount(have.size);
    if (bar) bar.value = Math.round((have.size / pages) * 100);
  }
  return have.size >= pages;
}
async function coverWebp(doc, spreads, printed = 1) {
  // Printed page n: in a spread PDF, PDF page ceil(n/2), left half for odd n, right half for even n.
  const page = await doc.getPage(spreads ? Math.ceil(printed / 2) : printed);
  const base = page.getViewport({ scale: 1 });
  const vp = page.getViewport({ scale: (spreads ? 960 : 480) / base.width });
  const c = document.createElement("canvas");
  c.width = Math.round(vp.width); c.height = Math.round(vp.height);
  await page.render({ canvas: c, canvasContext: c.getContext("2d"), viewport: vp }).promise;
  let out = c;
  // A spread holds two printed pages; the book's cover is printed page 1, its left half.
  if (spreads) { out = document.createElement("canvas"); out.width = Math.round(c.width / 2); out.height = c.height; out.getContext("2d").drawImage(c, printed % 2 ? 0 : c.width - out.width, 0, out.width, out.height, 0, 0, out.width, out.height); }
  return await new Promise((r) => out.toBlob(r, "image/webp", 0.82));
}
/** A cover picture the reviewer chose (JPEG, PNG, WebP…), made into a 480-pixel-wide WebP under 1 MB as the server wants. */
async function imageWebp(f) {
  // A cover sent as a PDF: its first page is the cover.
  if (f.type === "application/pdf" || /\.pdf$/i.test(f.name)) {
    const d = await pdfjs.getDocument({ data: new Uint8Array(await f.arrayBuffer()), ...OPTS }).promise;
    const vp = (await d.getPage(1)).getViewport({ scale: 1 });
    return await coverWebp(d, vp.width > vp.height * 1.15, 1);
  }
  const img = await createImageBitmap(f);
  const w = Math.min(480, img.width), h = Math.round(img.height * (w / img.width));
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const g = c.getContext("2d");
  g.fillStyle = "#fff"; g.fillRect(0, 0, w, h);
  g.drawImage(img, 0, 0, w, h);
  img.close();
  let blob = await new Promise((r) => c.toBlob(r, "image/webp", 0.82));
  if (blob && blob.size > 900 * 1024) blob = await new Promise((r) => c.toBlob(r, "image/webp", 0.6));
  return blob && blob.type === "image/webp" ? blob : null;
}

function panel() {
  const box = el("section", { class: "card bookup", "aria-labelledby": "bookup-h" });
  const file = el("input", { type: "file", accept: "application/pdf,.pdf", "aria-label": "Book PDF" });
  const coverFile = el("input", { type: "file", accept: "image/*,application/pdf,.pdf", "aria-label": "Cover picture" });
  const coverPreview = el("img", { class: "bookup-cover", alt: "", hidden: true });
  let coverPic = null; // the chosen cover, already made into the WebP that is sent
  coverFile.addEventListener("change", async () => {
    const f = coverFile.files && coverFile.files[0];
    if (coverPreview.src) URL.revokeObjectURL(coverPreview.src);
    coverPreview.removeAttribute("src"); coverPreview.hidden = true; coverPic = null;
    if (!f) return;
    try { coverPic = await imageWebp(f); } catch { coverPic = null; }
    if (coverPic) { coverPreview.src = URL.createObjectURL(coverPic); coverPreview.hidden = false; }
    else window.alert("That cover could not be read. Choose a picture (JPEG, PNG, WebP) or a PDF.");
  });
  const title = el("input", { maxlength: "200", "aria-label": "Title" });
  const author = el("input", { maxlength: "120", "aria-label": "Author" });
  const year = el("input", { maxlength: "20", "aria-label": "Year" });
  const lang = el("select", { "aria-label": "Language", "data-seg": "off" },...[["pck", "Paite"], ["mixed", "Paite and English"], ["en", "English"]].map(([v, t]) => el("option", { value: v, text: t })));
  const readable = el("input", { type: "checkbox", checked: true });
  const download = el("input", { type: "checkbox" });
  const cc = el("input", { type: "checkbox", checked: true }); // the authors shared these files for the open Paite dataset
  const how = el("input", { maxlength: "500", placeholder: "For example: WhatsApp from the author, 3 Dec 2026", "aria-label": "How did the author agree?" });
  const facts = el("p", { class: "meta" });
  const bar = el("progress", { max: "100", value: "0", hidden: true });
  const status = el("p", { class: "meta", role: "status" });
  const go = el("button", { type: "button", class: "go", text: "Upload the book", disabled: true });
  const lab = (t, input) => el("label", { class: "pubsrc-f" }, el("span", { text: t }), input);
  let doc = null, probe = null;

  file.addEventListener("change", async () => {
    const f = file.files && file.files[0];
    doc = null; go.disabled = true; facts.textContent = "";
    if (!f) return;
    if (f.size > 600 * 1024 * 1024) { facts.textContent = "That PDF is over 600 MB."; return; }
    facts.textContent = "Reading the PDF…";
    try {
      doc = await pdfjs.getDocument({ data: new Uint8Array(await f.arrayBuffer()), ...OPTS }).promise;
      const vp = (await doc.getPage(1)).getViewport({ scale: 1 });
      const sample = [1, 2, 3, Math.ceil(doc.numPages / 2), doc.numPages].filter((n, i, a) => n >= 1 && n <= doc.numPages && a.indexOf(n) === i);
      let chars = 0;
      for (const n of sample) chars += (await pageText(doc, n)).length;
      probe = { pages: doc.numPages, w: vp.width, h: vp.height, spreads: vp.width > vp.height * 1.15, scanned: chars / sample.length < 40, size: f.size };
      const meta = await doc.getMetadata().catch(() => null);
      if (!title.value) title.value = (meta && meta.info && meta.info.Title) || f.name.replace(/\.pdf$/i, "");
      facts.textContent = `${probe.pages} PDF pages · ${(f.size / 1048576).toFixed(1)} MB · ${probe.spreads ? "each page holds two printed pages" : "one printed page each"} · ${probe.scanned ? "scanned pictures: the AI will read the text" : "typed text"}`;
      go.disabled = false;
    } catch { facts.textContent = "This file could not be read as a PDF."; }
  });

  go.addEventListener("click", async () => {
    const f = file.files[0];
    if (!doc || !f) return;
    if (!title.value.trim() || !author.value.trim()) { status.textContent = "Write the title and the author."; return; }
    if (!how.value.trim()) { status.textContent = "How did the author agree? Write it in the box."; return; }
    go.disabled = true; file.disabled = true; bar.hidden = false;
    const start = await api("/start", { title: title.value.trim(), author: author.value.trim(), year: year.value.trim(), language: lang.value, readable: readable.checked, download: readable.checked && download.checked, cc: cc.checked, evidence: how.value.trim(), pages: probe.pages, pageW: probe.w, pageH: probe.h, spreads: probe.spreads, scanned: probe.scanned, size: probe.size });
    if (!start.ok) { status.textContent = say(start); go.disabled = false; file.disabled = false; return; }
    const id = start.data.id, part = start.data.partSize, total = Math.ceil(f.size / part), parts = [];
    for (let n = 1; n <= total; n++) {
      status.textContent = `Uploading part ${n} of ${total} (${Math.round(((n - 1) / total) * 100)}%)…`;
      let r = null;
      for (let tries = 0; tries < 3 && !(r && r.ok); tries++) r = await api(`/part?id=${id}&n=${n}`, undefined, f.slice((n - 1) * part, n * part));
      if (!r.ok) { status.textContent = `Upload stopped: ${say(r)}`; return; }
      parts.push({ partNumber: r.data.partNumber, etag: r.data.etag });
      bar.value = Math.round((n / total) * (probe.scanned ? 100 : 40));
    }
    const fin = await api("/finish", { id, parts });
    if (!fin.ok) { status.textContent = `Upload could not finish: ${say(fin)}`; return; }
    // The chosen cover picture if there is one, otherwise the PDF's first printed page.
    let coverNote = "";
    if (coverPic) {
      const cr = await api(`/cover?id=${id}`, undefined, coverPic);
      coverNote = cr.ok ? "ok" : "The cover picture could not be saved; the PDF's first page is used. Use Upload cover in Books Added to try again.";
    }
    if (coverNote !== "ok") { try { const cover = await coverWebp(doc, probe.spreads); if (cover) await api(`/cover?id=${id}`, undefined, cover); } catch { /* the shelf shows the title instead */ } }
    if (coverNote && coverNote !== "ok") window.alert(coverNote);
    // The reader shows these pictures, so a page opens at once instead of being drawn from the PDF.
    if (readable.checked) await makePictures(id, doc, status, null);
    // A scanned book's upload is done here: its own bar is full, and the AI reading below has a bar of its own.
    if (probe.scanned) { bar.value = 100; status.textContent = "Upload complete. The pages are pictures: read them with the AI below."; aiReader(box, id, doc, fin.data.slug); return; }
    for (let n = 1; n <= probe.pages; n++) {
      status.textContent = `Adding the text: page ${n} of ${probe.pages}…`;
      const text = await pageText(doc, n);
      let r = await api("/text", { id, page: n, text });
      for (let fails = 0; !r.ok && fails < WAITS.length; fails++) {
        status.textContent = `Page ${n} did not go through. Trying again in ${WAITS[fails]} s…`;
        await wait(WAITS[fails] * 1000);
        r = await api("/text", { id, page: n, text });
      }
      if (!r.ok) { status.textContent = `Stopped at page ${n}: ${say(r)}`; return; }
      bar.value = 40 + Math.round((n / probe.pages) * 60);
    }
    status.textContent = `Upload complete: all ${probe.pages} pages are in.`;
    done(box, fin.data.slug, status);
  });

  box.append(el("h2", { id: "bookup-h", text: "Add a Book (PDF)" }),
    el("p", { class: "meta", text: "A book the author shared with us. Its text becomes a wiki source that a second reviewer approves; if the author agreed, people can then read the real pages at Laibu (/books)." }),
    lab("PDF file", file), facts,
    lab("Cover picture (optional: if left empty, the PDF's first page is the cover)", coverFile), coverPreview,
    el("div", { class: "row" }, lab("Title", title), lab("Author", author)),
    el("div", { class: "row" }, lab("Year", year), lab("Language", lang)),
    lab("How did the author agree?", how),
    el("label", { class: "bookup-ok" }, readable, el("span", { text: " The author agrees that anyone may read the whole book online." })),
    el("label", { class: "bookup-ok" }, download, el("span", { text: " The author also agrees that anyone may download the PDF." })),
    el("label", { class: "bookup-ok" }, cc, el("span", { text: " The author agrees that its text may go into the open Paite dataset under CC BY 4.0 (anyone may reuse it with credit, including to train AI)." })),
    el("div", { class: "row" }, go), bar, status);
  return box;
}

const WAITS = [3, 10, 30, 60];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function done(box, slug, after) {
  // Right under the form's own status line when there is one: the Books Added list sits at the end of the box.
  const p = el("p", null, "The book is in. Its source is now in the Pending list for a second reviewer. Preview: ", el("a", { href: `/books/${slug}`, target: "_blank", rel: "noopener", text: `/books/${slug}` }));
  if (after) after.after(p); else box.append(p);
}

/** Scanned pages: draw each page and let the site's AI read it. Picks up where it stopped. */
function aiReader(box, id, doc, slug) {
  const wrap = el("div", { class: "bookai" });
  const bar = el("progress", { max: "100", value: "0" });
  const status = el("p", { class: "meta", role: "status" });
  const go = el("button", { type: "button", class: "go", text: "Read the pages with the AI" });
  const stop = el("button", { type: "button", text: "Pause", hidden: true });
  let running = false;
  stop.addEventListener("click", () => { running = false; stop.hidden = true; status.textContent = "Paused. Press the button to go on."; });
  go.addEventListener("click", async () => {
    const st = await api(`/status?id=${id}`);
    if (!st.ok) { status.textContent = say(st); return; }
    if (!doc) doc = await pdfjs.getDocument({ url: `/books/${st.data.book.slug}/file`, disableAutoFetch: true, disableStream: true, ...OPTS }).promise;
    const pages = st.data.book.pages, have = new Set(st.data.pagesDone);
    running = true; go.hidden = true; stop.hidden = false;
    let fails = 0;
    for (let n = 1; n <= pages && running; n++) {
      if (have.has(n)) { bar.value = Math.round((n / pages) * 100); continue; }
      status.textContent = `The AI is reading page ${n} of ${pages} · ${have.size} done (${Math.round((have.size / pages) * 100)}%)…`;
      const jpeg = await pageJpeg(doc, n, 1500);
      const r = await api("/ocr", { id, page: n, image: await toB64(jpeg) });
      if (!r.ok) {
        if (r.data.error === "no_ai" || r.data.error === "source_decided") { status.textContent = say(r); running = false; break; }
        if (++fails >= WAITS.length + 1) { status.textContent = `Stopped at page ${n}: ${say(r)}`; running = false; break; }
        const s = WAITS[fails - 1];
        status.textContent = `Page ${n} did not go through. Trying again in ${s} s…`;
        await wait(s * 1000);
        if (!running) break;
        n--; continue;
      }
      fails = 0; have.add(n);
      bar.value = Math.round((n / pages) * 100);
    }
    stop.hidden = true; go.hidden = false;
    if (have.size >= pages) { status.textContent = `All ${pages} pages read. Proofread the passages in the source before approving it.`; done(wrap, slug); }
    else if (running === false && !status.textContent.startsWith("Stopped")) go.textContent = "Go on reading";
  });
  wrap.append(el("h3", { text: "Read the pages with the AI" }), el("p", { class: "meta", text: "Each page is drawn as a picture and read by the AI set up in Settings. It takes a little while per page and uses the AI key, so it can be paused and picked up later from the same place." }), el("div", { class: "row" }, go, stop), bar, status);
  box.append(wrap);
}

/** Books already added: one card each, with what is done and what can be done next. */
const LIST_CSS = `
.bl{list-style:none;margin:10px 0 0;padding:0;display:grid;gap:12px}
.bl-item{display:grid;grid-template-columns:60px minmax(0,1fr);gap:16px;padding:16px;border:1px solid var(--line,#e3ddd0);border-radius:14px}
.bl-cover{width:60px;height:80px;border-radius:2px 6px 6px 2px;overflow:hidden;background:#efe8da;box-shadow:inset 3px 0 4px -2px rgba(0,0,0,.25),0 4px 10px rgba(30,22,12,.16)}
.bl-cover img{width:100%;height:100%;object-fit:cover;display:block}
.bl-body{min-width:0;display:grid;gap:10px;align-content:start}
.bl-head h4{margin:0;font-size:1rem;font-weight:600;line-height:1.3}
.bl-head p{margin:2px 0 0;font-size:.82rem;color:var(--muted,#6b6459)}
.bl-chips{display:flex;flex-wrap:wrap;gap:6px}
.bl-chip{font-size:.74rem;line-height:1.5;padding:1px 9px;border-radius:999px;background:rgba(127,127,127,.12);color:var(--muted,#6b6459);white-space:nowrap}
.bl-chip.ok{background:rgba(61,154,69,.14);color:#3d9a45}
.bl-chip.warn{background:rgba(199,134,27,.15);color:#c7861b}
.bl-actions{display:flex;flex-wrap:wrap;gap:6px}
.bl .bl-btn{width:auto!important;min-width:0!important;max-width:none!important;min-height:0!important;height:auto!important;flex:none!important;margin:0!important;padding:6px 12px!important;font:inherit;font-size:.8rem!important;line-height:1.25!important;border-radius:8px!important;border:1px solid var(--line,#d9d2c3);background:transparent;color:inherit;text-decoration:none;cursor:pointer;display:inline-flex!important;align-items:center;box-shadow:none;writing-mode:horizontal-tb;white-space:nowrap}
.bl .bl-btn::before,.bl .bl-btn::after{content:none!important;display:none!important}
.bl .bl-btn:hover:not(:disabled){background:rgba(127,127,127,.1)}
.bl .bl-btn.primary{background:var(--fg,#1d1a16)!important;color:var(--bg,#fff)!important;border-color:var(--fg,#1d1a16)!important}
.bl .bl-btn.primary:hover:not(:disabled){opacity:.88;background:var(--fg,#1d1a16)}
.bl .bl-btn:disabled{opacity:.45;cursor:default}
.bl-job{display:grid;gap:6px;padding:10px 12px;border-radius:10px;background:rgba(127,127,127,.08)}
.bl-job[hidden]{display:none}
.bl-job-top{display:flex;align-items:center;gap:10px}
.bl-job progress{flex:1;width:auto;height:6px;margin:0;-webkit-appearance:none;appearance:none;border:0;border-radius:3px;overflow:hidden;background:rgba(127,127,127,.2)}
.bl-job progress::-webkit-progress-bar{background:rgba(127,127,127,.2)}
.bl-job progress::-webkit-progress-value{background:var(--fg,#1d1a16);border-radius:3px}
.bl-job progress::-moz-progress-bar{background:var(--fg,#1d1a16)}
.bl-job p{margin:0;font-size:.78rem;color:var(--muted,#6b6459);font-variant-numeric:tabular-nums}
@media (max-width:520px){.bl-item{grid-template-columns:1fr}.bl-cover{display:none}}`;
function chip(text, kind) { return el("span", { class: `bl-chip${kind ? ` ${kind}` : ""}`, text }); }
function btn(text, onClick, primary) { return el("button", { type: "button", class: `bl-btn${primary ? " primary" : ""}`, text, on: { click: onClick } }); }

async function list(box) {
  const r = await api("/list");
  if (!r.ok || !r.data.books || !r.data.books.length) return;
  if (!document.getElementById("bl-css")) document.head.append(el("style", { id: "bl-css", text: LIST_CSS }));
  const ul = el("ul", { class: "bl" });
  for (const b of r.data.books) ul.append(card(b));
  box.append(el("h3", { text: "Books Added" }), ul);
}

function card(b) {
  const ready = b.status === "ready";
  const li = el("li", { class: "bl-item" });
  const cover = el("div", { class: "bl-cover" });
  if (ready && b.has_cover) cover.append(el("img", { src: `/books/${b.slug}/cover`, alt: "", loading: "lazy" }));

  // What is done: review, text, pictures, downloads.
  const chips = el("div", { class: "bl-chips" });
  const picChip = chip(""), dlChip = chip("");
  const showPics = () => { picChip.textContent = `Pictures ${b.pictures}/${b.pages}`; picChip.className = `bl-chip ${b.pictures >= b.pages ? "ok" : "warn"}`; };
  const showDl = () => { dlChip.textContent = b.downloadable ? "Download on" : "Download off"; dlChip.className = `bl-chip${b.downloadable ? " ok" : ""}`; };
  if (!ready) chips.append(chip("Upload not finished", "warn"));
  else {
    const s = b.sourceStatus;
    chips.append(chip(s === "approved" ? "Approved" : s === "pending" ? "Waiting for review" : s === "rejected" ? "Rejected" : "No source", s === "approved" ? "ok" : "warn"));
    chips.append(chip(`Text ${b.pagesDone}/${b.pages}`, b.pagesDone >= b.pages ? "ok" : "warn"));
    showPics(); showDl();
    chips.append(picChip, dlChip);
  }

  // A job in progress (making pictures): a slim bar with Pause beside it, and one line of text.
  const bar = el("progress", { max: "100", value: "0" });
  const status = el("p", { role: "status" });
  const top = el("div", { class: "bl-job-top" }, bar);
  const job = el("div", { class: "bl-job", hidden: true }, top, status);

  const actions = el("div", { class: "bl-actions" });
  if (ready) {
    if (b.pictures < b.pages) {
      const make = btn(b.pictures ? "Continue page pictures" : "Make page pictures", async () => {
        make.disabled = true; job.hidden = false; status.textContent = "Opening the PDF…";
        bar.value = Math.round((b.pictures / b.pages) * 100);
        let running = true;
        const pause = btn("Pause", () => { running = false; pause.disabled = true; status.textContent = "Pausing after this page…"; });
        top.append(pause);
        try {
          // The whole PDF comes down once (big parts), then every page is drawn from it.
          const d = await pdfjs.getDocument({ url: `/books/${b.slug}/file`, rangeChunkSize: 8 << 20, ...OPTS }).promise;
          const all = await makePictures(b.id, d, status, bar, () => running, (n) => { b.pictures = n; showPics(); });
          if (all) { status.textContent = "Done. Every page has its picture, so the book opens at once."; make.remove(); }
          else { if (!running) status.textContent = "Paused. Continue any time; finished pages are kept."; make.disabled = false; make.textContent = "Continue page pictures"; }
        } catch { status.textContent = "The PDF could not be opened."; make.disabled = false; }
        pause.remove();
      }, true);
      actions.append(make);
    }
    actions.append(el("a", { class: "bl-btn", href: `/books/${b.slug}`, target: "_blank", rel: "noopener", text: "Preview" }));
    // Draw the shelf cover again from a chosen printed page (for a spread PDF, half of a PDF page).
    const coverBtn = btn("Remake cover", async () => {
      const total = b.spreads ? b.pages * 2 : b.pages;
      const asked = window.prompt(`Which page is the cover? Type its number as the reader shows it (1 to ${total}).`, "1");
      if (asked === null) return;
      const at = Math.trunc(Number(asked));
      if (!(at >= 1 && at <= total)) { window.alert(`Type a page number from 1 to ${total}.`); return; }
      coverBtn.disabled = true; coverBtn.textContent = "Drawing…";
      try {
        const d = await pdfjs.getDocument({ url: `/books/${b.slug}/file`, disableAutoFetch: true, disableStream: true, ...OPTS }).promise;
        const c = await coverWebp(d, !!b.spreads, at);
        const res = c ? await api(`/cover?id=${b.id}`, undefined, c) : { ok: false, data: {} };
        if (res.ok) { cover.replaceChildren(el("img", { src: `/books/${b.slug}/cover?t=${Date.now()}`, alt: "" })); coverBtn.textContent = "Remake cover"; }
        else coverBtn.textContent = "Could not save";
      } catch { coverBtn.textContent = "Could not draw"; }
      coverBtn.disabled = false;
    });
    const dlBtn = btn(b.downloadable ? "Turn off download" : "Allow download", async () => {
      const on = !b.downloadable;
      if (on && !window.confirm("Allow anyone to download this book's PDF? Only do this if the author agreed.")) return;
      dlBtn.disabled = true;
      const res = await api("/download", { id: b.id, on });
      if (res.ok) { b.downloadable = on ? 1 : 0; dlBtn.textContent = on ? "Turn off download" : "Allow download"; showDl(); } else window.alert(say(res));
      dlBtn.disabled = false;
    });
    // Or a cover picture from the computer or phone (a photo or scan of the real cover).
    const pick = el("input", { type: "file", accept: "image/*,application/pdf,.pdf", hidden: true });
    const upBtn = btn("Upload cover", () => pick.click());
    pick.addEventListener("change", async () => {
      const f = pick.files && pick.files[0];
      if (!f) return;
      upBtn.disabled = true; upBtn.textContent = "Saving…";
      try {
        const c = await imageWebp(f);
        const res = c ? await api(`/cover?id=${b.id}`, undefined, c) : { ok: false, data: {} };
        if (res.ok) { cover.replaceChildren(el("img", { src: `/books/${b.slug}/cover?t=${Date.now()}`, alt: "" })); upBtn.textContent = "Upload cover"; }
        else upBtn.textContent = "Could not save";
      } catch { upBtn.textContent = "Could not read"; }
      upBtn.disabled = false; pick.value = "";
    });
    actions.append(coverBtn, upBtn, pick, dlBtn);
    if (b.scanned && b.pagesDone < b.pages && (b.sourceStatus === "pending" || b.sourceStatus === "approved")) {
      const ai = btn("Continue AI reading", () => { ai.remove(); aiReader(body, b.id, null, b.slug); });
      actions.append(ai);
    }
  }

  const body = el("div", { class: "bl-body" },
    el("div", { class: "bl-head" }, el("h4", { text: b.title }), el("p", { text: `${b.author} · ${b.pages} pages` })),
    chips, actions, job);
  li.append(cover, body);
  return li;
}

const me = document.querySelector('script[src^="/review/books-upload.js"]');
if (!me || me.dataset.admin !== "1") {
  const box = panel();
  // wiki.js builds the page after its first request; wait briefly for "Add a Source" to place the card after it.
  let tries = 0;
  const place = () => {
    const anchor = [...document.querySelectorAll("h2")].find((h) => /^Add a Source/.test(h.textContent.trim()));
    const host = anchor ? anchor.closest("section") : null;
    if (host) host.after(box);
    else if (++tries < 30) return setTimeout(place, 150);
    else (document.querySelector("main") || document.body).append(box);
    list(box);
  };
  place();
}
