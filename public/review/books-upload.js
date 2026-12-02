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
  let data = {};
  try { data = await r.json(); } catch { /* not JSON */ }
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
async function makePictures(id, doc, status, bar, isRunning = () => true) {
  const st = await api(`/pictures?id=${id}`);
  if (!st.ok) { status.textContent = say(st); return false; }
  const pages = st.data.pages, have = new Set(st.data.have);
  for (let n = 1; n <= pages && isRunning(); n++) {
    if (have.has(n)) continue;
    status.textContent = `Making page pictures for quick reading: page ${n} of ${pages} (${Math.round((have.size / pages) * 100)}%)…`;
    let r = null;
    for (let tries = 0; tries < 3 && !(r && r.ok); tries++) {
      try { const pic = await pageWebp(doc, n); r = pic ? await api(`/picture?id=${id}&n=${n}`, undefined, pic) : { ok: false, status: 0, data: { error: "This browser cannot make WebP pictures. Use Chrome, Edge or Firefox." } }; }
      catch { r = { ok: false, status: 0, data: { error: "page could not be drawn" } }; }
      if (r.data.error && r.status === 0) break;
    }
    if (!r.ok) { status.textContent = `Pictures stopped at page ${n}: ${say(r)}`; return false; }
    have.add(n);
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

function panel() {
  const box = el("section", { class: "card bookup", "aria-labelledby": "bookup-h" });
  const file = el("input", { type: "file", accept: "application/pdf,.pdf", "aria-label": "Book PDF" });
  const title = el("input", { maxlength: "200", "aria-label": "Title" });
  const author = el("input", { maxlength: "120", "aria-label": "Author" });
  const year = el("input", { maxlength: "20", "aria-label": "Year" });
  const lang = el("select", { "aria-label": "Language", "data-seg": "off" },...[["pck", "Paite"], ["mixed", "Paite and English"], ["en", "English"]].map(([v, t]) => el("option", { value: v, text: t })));
  const readable = el("input", { type: "checkbox", checked: true });
  const download = el("input", { type: "checkbox" });
  const cc = el("input", { type: "checkbox", checked: true }); // the authors shared these files for the open Paite dataset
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
    go.disabled = true; file.disabled = true; bar.hidden = false;
    const start = await api("/start", { title: title.value.trim(), author: author.value.trim(), year: year.value.trim(), language: lang.value, readable: readable.checked, download: readable.checked && download.checked, cc: cc.checked, pages: probe.pages, pageW: probe.w, pageH: probe.h, spreads: probe.spreads, scanned: probe.scanned, size: probe.size });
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
    try { const cover = await coverWebp(doc, probe.spreads); if (cover) await api(`/cover?id=${id}`, undefined, cover); } catch { /* the shelf shows the title instead */ }
    // The reader shows these pictures, so a page opens at once instead of being drawn from the PDF.
    if (readable.checked) await makePictures(id, doc, status, null);
    // A scanned book's upload is done here: its own bar is full, and the AI reading below has a bar of its own.
    if (probe.scanned) { bar.value = 100; status.textContent = "Upload complete. The pages are pictures: read them with the AI below."; aiReader(box, id, doc, fin.data.slug); return; }
    for (let n = 1; n <= probe.pages; n++) {
      status.textContent = `Adding the text: page ${n} of ${probe.pages}…`;
      const r = await api("/text", { id, page: n, text: await pageText(doc, n) });
      if (!r.ok) { status.textContent = `Stopped at page ${n}: ${say(r)}`; return; }
      bar.value = 40 + Math.round((n / probe.pages) * 60);
    }
    done(box, fin.data.slug);
  });

  box.append(el("h2", { id: "bookup-h", text: "Add a Book (PDF)" }),
    el("p", { class: "meta", text: "A book the author shared with us. Its text becomes a wiki source that a second reviewer approves; if the author agreed, people can then read the real pages at Laibu (/books)." }),
    lab("PDF file", file), facts,
    el("div", { class: "row" }, lab("Title", title), lab("Author", author)),
    el("div", { class: "row" }, lab("Year", year), lab("Language", lang)),
    el("label", { class: "bookup-ok" }, readable, el("span", { text: " The author agrees that anyone may read the whole book online." })),
    el("label", { class: "bookup-ok" }, download, el("span", { text: " The author also agrees that anyone may download the PDF." })),
    el("label", { class: "bookup-ok" }, cc, el("span", { text: " The author agrees that its text may go into the open Paite dataset under CC BY 4.0 (anyone may reuse it with credit, including to train AI)." })),
    el("div", { class: "row" }, go), bar, status);
  return box;
}

function done(box, slug) {
  box.append(el("p", null, "The book is in. Its source is now in the Pending list for a second reviewer. Preview: ", el("a", { href: `/books/${slug}`, target: "_blank", rel: "noopener", text: `/books/${slug}` })));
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
        if (++fails >= 3) { status.textContent = `Stopped at page ${n}: ${say(r)}`; running = false; break; }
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

/** Books already added: go on reading the pages of a scanned one, or open the preview. */
async function list(box) {
  const r = await api("/list");
  if (!r.ok || !r.data.books || !r.data.books.length) return;
  const ul = el("ul", { class: "booklist" });
  for (const b of r.data.books) {
    const li = el("li", null, el("b", { text: b.title }), el("span", { class: "meta", text: ` ${b.author} · ${b.pages} pages · ${b.status === "ready" ? `source ${b.sourceStatus || "?"}` : "upload not finished"} · text on ${b.pagesDone} of ${b.pages} pages` }));
    if (b.status === "ready") li.append(" ", el("a", { href: `/books/${b.slug}`, target: "_blank", rel: "noopener", text: "Preview" }));
    // Draw the shelf cover again from the book's first printed page (for a spread PDF, the left half).
    if (b.status === "ready") li.append(" ", el("button", { type: "button", text: "Remake Cover", on: { click: async (e) => {
      const total = b.spreads ? b.pages * 2 : b.pages;
      const asked = window.prompt(`Which page is the cover? Type its number as the reader shows it (1 to ${total}).`, "1");
      if (asked === null) return;
      const at = Math.trunc(Number(asked));
      if (!(at >= 1 && at <= total)) { window.alert(`Type a page number from 1 to ${total}.`); return; }
      const btn = e.target; btn.disabled = true; btn.textContent = "Drawing the cover…";
      try {
        const d = await pdfjs.getDocument({ url: `/books/${b.slug}/file`, disableAutoFetch: true, disableStream: true, ...OPTS }).promise;
        const cover = await coverWebp(d, !!b.spreads, at);
        const r = cover ? await api(`/cover?id=${b.id}`, undefined, cover) : { ok: false, data: {} };
        btn.textContent = r.ok ? "Cover remade" : "Could not save the cover";
      } catch { btn.textContent = "Could not draw the cover"; }
      btn.disabled = false;
    } } }));
    if (b.status === "ready") {
      // Page pictures make the book open at once; a book added before them can have them made here.
      const pics = el("span", { class: "meta", text: ` · pictures for ${b.pictures} of ${b.pages} pages` });
      li.append(pics);
      if (b.pictures < b.pages) li.append(" ", el("button", { type: "button", text: b.pictures ? "Go on making page pictures" : "Make page pictures", on: { click: async (e) => {
        const btn = e.target; btn.disabled = true;
        const bar = el("progress", { max: "100", value: String(Math.round((b.pictures / b.pages) * 100)) });
        const status = el("p", { class: "meta", role: "status", text: "Opening the PDF…" });
        let running = true;
        const stop = el("button", { type: "button", text: "Pause", on: { click: () => { running = false; stop.disabled = true; status.textContent = "Pausing after this page…"; } } });
        li.append(el("div", { class: "bookai" }, bar, " ", stop, status));
        try {
          // The whole PDF comes down once (big parts), then every page is drawn from it.
          const d = await pdfjs.getDocument({ url: `/books/${b.slug}/file`, rangeChunkSize: 8 << 20, ...OPTS }).promise;
          const all = await makePictures(b.id, d, status, bar, () => running);
          status.textContent = all ? "Every page has its picture. The book now opens at once." : running ? status.textContent : "Paused. Press the button to go on.";
          if (all) { btn.remove(); stop.remove(); } else { btn.disabled = false; btn.textContent = "Go on making page pictures"; stop.remove(); }
        } catch { status.textContent = "The PDF could not be opened."; btn.disabled = false; stop.remove(); }
      } } }));
      li.append(" ", el("button", { type: "button", text: b.downloadable ? "Stop downloads" : "Allow download", on: { click: async (e) => {
        const btn = e.target, on = !b.downloadable;
        if (on && !window.confirm("Allow anyone to download this book's PDF? Only do this if the author agreed.")) return;
        btn.disabled = true;
        const r = await api("/download", { id: b.id, on });
        if (r.ok) { b.downloadable = on ? 1 : 0; btn.textContent = on ? "Stop downloads" : "Allow download"; } else window.alert(say(r));
        btn.disabled = false;
      } } }));
    }
    if (b.status === "ready" && b.scanned && b.pagesDone < b.pages && (b.sourceStatus === "pending" || b.sourceStatus === "approved")) li.append(" ", el("button", { type: "button", text: "Go on with the AI", on: { click: (e) => { e.target.remove(); aiReader(li, b.id, null, b.slug); } } }));
    ul.append(li);
  }
  box.append(el("h3", { text: "Books Added" }), ul);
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
