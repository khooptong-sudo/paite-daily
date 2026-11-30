// The desk editor (plans/editor-v2.md, phase 2): what-you-see editing for long-form fields.
// Built once with `npm run build:desk` into public/vendor/desk.js (window.Desk). Any textarea with
// data-editor="desk" is mounted; the textarea stays in the page as the value holder, holding marker
// text (src/marks.ts), so forms, autosave and drafts keep working unchanged.
import { Editor, Node, Mark, mergeAttributes } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Heading from "@tiptap/extension-heading";
import Blockquote from "@tiptap/extension-blockquote";
import Superscript from "@tiptap/extension-superscript";
import { Table, TableRow, TableHeader, TableCell } from "@tiptap/extension-table";
import { serialize, countWords } from "./serialize.js";

// ── Schema: the marker formats as editor nodes and marks. Each parses the HTML Marks.renderMarks makes.
const MagHeading = Heading.extend({
  parseHTML() { return [1, 2, 3].map((level) => ({ tag: `h${level + 1}`, attrs: { level } })).concat([{ tag: "h1", attrs: { level: 1 } }]); },
  renderHTML({ node, HTMLAttributes }) { return [`h${node.attrs.level + 1}`, HTMLAttributes, 0]; },
}).configure({ levels: [1, 2, 3] });

const Quote = Blockquote.extend({
  addAttributes() {
    return { pull: { default: false, parseHTML: (el) => el.classList.contains("pull"), renderHTML: (a) => (a.pull ? { class: "pull" } : {}) } };
  },
});

const SmallCaps = Mark.create({
  name: "smallCaps",
  parseHTML() { return [{ tag: "span.sc" }]; },
  renderHTML({ HTMLAttributes }) { return ["span", mergeAttributes(HTMLAttributes, { class: "sc" }), 0]; },
});

const Box = Node.create({
  name: "box",
  group: "block",
  content: "block+",
  defining: true,
  addAttributes() {
    return { kind: { default: "center", parseHTML: (el) => el.getAttribute("data-box") || (el.classList.contains("dropcap") ? "dropcap" : el.classList.contains("al-right") ? "right" : "center") } };
  },
  parseHTML() {
    return [{ tag: "div.al-center", attrs: { kind: "center" } }, { tag: "div.al-right", attrs: { kind: "right" } }, { tag: "div.dropcap", attrs: { kind: "dropcap" } }];
  },
  renderHTML({ node }) { return ["div", { class: node.attrs.kind === "dropcap" ? "dropcap" : `al-${node.attrs.kind}`, "data-box": node.attrs.kind }, 0]; },
});

const Poem = Node.create({
  name: "poem",
  group: "block",
  content: "inline*",
  defining: true,
  parseHTML() { return [{ tag: "div.poem" }]; },
  renderHTML() { return ["div", { class: "poem" }, 0]; },
  addKeyboardShortcuts() {
    return { Enter: ({ editor }) => (editor.isActive("poem") ? editor.commands.setHardBreak() : false) };
  },
});

const FootnoteRef = Node.create({
  name: "footnoteRef",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() { return { id: { default: "1", parseHTML: (el) => el.getAttribute("data-fn") || (el.textContent || "").trim() || "1" } }; },
  parseHTML() { return [{ tag: "sup.fn", priority: 100 }]; },
  renderHTML({ node }) { return ["sup", { class: "fn", "data-fn": node.attrs.id }, String(node.attrs.id)]; },
});

const FootnoteDef = Node.create({
  name: "footnoteDef",
  group: "block",
  content: "inline*",
  addAttributes() { return { id: { default: "1", parseHTML: (el) => el.getAttribute("data-fn") || (el.id || "").replace(/^fn-/, "") || "1" } }; },
  parseHTML() {
    return [
      { tag: "ol.notes", priority: 100, skip: true },
      { tag: "ol.notes > li", priority: 100 },
      { tag: "p.fndef", priority: 100 },
    ];
  },
  renderHTML({ node }) { return ["p", { class: "fndef", "data-fn": node.attrs.id }, 0]; },
});

const Figure = Node.create({
  name: "figure",
  group: "block",
  atom: true,
  draggable: true,
  addAttributes() {
    const cap = (el) => el.querySelector("figcaption"), cr = (el) => { const c = cap(el); return c && c.querySelector(".credit"); };
    return {
      id: { default: "", parseHTML: (el) => ((el.querySelector("img") || {}).getAttribute?.("src") || "").replace(/^\/img\//, "") },
      credit: { default: "", parseHTML: (el) => el.getAttribute("data-credit") || (cr(el) ? cr(el).textContent.trim() : "") },
      caption: { default: "", parseHTML: (el) => el.getAttribute("data-caption") || (cap(el) ? cap(el).textContent.replace(cr(el) ? cr(el).textContent : "", "").trim() : "") },
    };
  },
  parseHTML() { return [{ tag: "figure" }]; },
  renderHTML({ node }) {
    const a = node.attrs;
    return ["figure", { "data-caption": a.caption, "data-credit": a.credit }, ["img", { src: `/img/${a.id}`, alt: a.caption }], ["figcaption", {}, a.caption + (a.credit ? ` — ${a.credit}` : "")]];
  },
});

const extensions = [
  StarterKit.configure({
    heading: false,
    blockquote: false,
    underline: false,
    link: { openOnClick: false, autolink: true, linkOnPaste: true, protocols: ["mailto"], HTMLAttributes: { rel: "nofollow noopener", target: "_blank" } },
  }),
  MagHeading, Quote, SmallCaps, Superscript, Box, Poem, FootnoteRef, FootnoteDef, Figure,
  Table.configure({ resizable: false }), TableRow, TableHeader, TableCell,
];

// ── Small DOM helpers.
const h = (tag, attrs, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "on") for (const [ev, fn] of Object.entries(v)) n.addEventListener(ev, fn);
    else n.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids) if (k != null) n.append(k);
  return n;
};
const ICON = {
  link: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
  quote: "M7 7h4v4H8c0 2 1 3 3 3v2c-3 0-5-2-5-5V7zm8 0h4v4h-3c0 2 1 3 3 3v2c-3 0-5-2-5-5V7z",
  ul: "M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01",
  ol: "M10 6h10M10 12h10M10 18h10M4 5h1v4M4 9h2M4 15h2l-2 3h2",
  hr: "M4 12h4M10 12h4M16 12h4",
  left: "M4 6h16M4 10h10M4 14h16M4 18h10",
  center: "M4 6h16M7 10h10M4 14h16M7 18h10",
  right: "M4 6h16M10 10h10M4 14h16M10 18h10",
  table: "M4 5h16v14H4zM4 10h16M4 15h16M10 5v14",
  image: "M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15 9.5h.01",
  undo: "M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3",
  redo: "M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3",
  clear: "M6 6l12 12M9 4h9M13 4l-4 16",
  find: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4",
  eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  full: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
};
const icon = (name) => {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("aria-hidden", "true");
  const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
  p.setAttribute("d", ICON[name]); s.append(p);
  return s;
};
const MOD = /Mac|iPhone|iPad/.test(navigator.platform || "") ? "⌘" : "Ctrl+";
const nativeValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
const toHtml = (text) => (window.Marks ? window.Marks.renderMarks(text || "", { block: true }) : (text || "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c])).replace(/\n/g, "<br>"));

// ── One editor.
let count = 0;
function mount(ta) {
  if (ta.__desk) return ta.__desk;
  // The backup belongs to this document: the page, the field's place on it, and the text it opened with.
  // After a save and reload the opening text differs, so an old backup is never offered for it.
  const start = nativeValue.get.call(ta);
  let hash = 5381;
  for (let i = 0; i < start.length; i++) hash = ((hash << 5) + hash + start.charCodeAt(i)) | 0;
  const key = `desk:${location.pathname}:${count++}:${(hash >>> 0).toString(36)}`;
  const wrap = h("div", { class: "desk" });
  const bar = h("div", { class: "desk-bar", role: "toolbar", "aria-label": "Formatting" });
  const surface = h("div", { class: "desk-surface" });
  const status = h("div", { class: "desk-status", "aria-live": "polite" });
  const findBar = h("div", { class: "desk-find", hidden: true });
  wrap.append(bar, findBar, surface, status);
  ta.after(wrap);
  ta.hidden = true;
  ta.classList.add("desk-holder");

  let syncing = false;
  const editor = new Editor({
    element: surface,
    extensions,
    content: toHtml(nativeValue.get.call(ta)),
    editable: !ta.disabled,
    editorProps: { attributes: { class: "desk-doc wbody", spellcheck: "true", "aria-label": ta.getAttribute("aria-label") || "Text", role: "textbox", "aria-multiline": "true" } },
    onUpdate: () => push(),
    onSelectionUpdate: () => refresh(),
    onTransaction: () => refresh(),
  });
  const text = () => serialize(editor.getJSON());

  // Keep the textarea's value in marker text; a page setting .value loads it into the editor.
  function push() {
    const t = text();
    syncing = true;
    nativeValue.set.call(ta, t);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    syncing = false;
    backup(t);
    counts(t);
  }
  Object.defineProperty(ta, "value", {
    configurable: true,
    get() { return nativeValue.get.call(ta); },
    set(v) {
      nativeValue.set.call(ta, v);
      if (!syncing) { editor.commands.setContent(toHtml(v), { emitUpdate: false }); counts(text()); }
    },
  });
  new MutationObserver(() => editor.setEditable(!ta.disabled)).observe(ta, { attributes: true, attributeFilter: ["disabled"] });

  // ── Toolbar.
  const buttons = [];
  const btn = (label, title, run, opts = {}) => {
    const b = h("button", { type: "button", class: "desk-btn" + (opts.cls ? " " + opts.cls : ""), title, "aria-label": title, on: { mousedown: (e) => e.preventDefault(), click: () => { run(); editor.commands.focus(); } } });
    b.append(typeof label === "string" && ICON[label] ? icon(label) : label);
    if (opts.active) buttons.push([b, opts.active]);
    return b;
  };
  const sep = () => h("span", { class: "desk-sep", "aria-hidden": "true" });
  const chain = () => editor.chain().focus();

  const style = h("select", { class: "desk-style", "aria-label": "Text style", on: { change: () => {
    const v = style.value;
    if (v === "p") chain().setParagraph().run(); else chain().setHeading({ level: Number(v) }).run();
  } } }, h("option", { value: "p" }, "Paragraph"), h("option", { value: "1" }, "Heading 1"), h("option", { value: "2" }, "Heading 2"), h("option", { value: "3" }, "Heading 3"));

  const link = () => {
    const prev = editor.getAttributes("link").href || "https://";
    const url = window.prompt("Link address (https://… or mailto:…). Leave empty to remove the link.", prev);
    if (url === null) return;
    if (!url.trim() || url === "https://") { chain().extendMarkRange("link").unsetLink().run(); return; }
    if (!/^(?:https?:\/\/|mailto:)[^\s)]+$/.test(url.trim())) { window.alert("A link must start with https://, http:// or mailto: and have no spaces."); return; }
    chain().extendMarkRange("link").setLink({ href: url.trim() }).run();
  };
  const footnote = () => {
    const note = window.prompt("Footnote text");
    if (!note || !note.trim()) return;
    let max = 0;
    editor.state.doc.descendants((n) => { if (n.type.name === "footnoteRef" || n.type.name === "footnoteDef") max = Math.max(max, Number(n.attrs.id) || 0); });
    const id = String(max + 1);
    chain().insertContent({ type: "footnoteRef", attrs: { id } }).run();
    const end = editor.state.doc.content.size;
    editor.chain().insertContentAt(end, { type: "footnoteDef", attrs: { id }, content: [{ type: "text", text: note.trim() }] }).run();
  };
  const inBox = (kind) => editor.isActive("box", { kind });
  const toggleBox = (kind) => { if (inBox(kind)) chain().lift("box").run(); else { if (editor.isActive("box")) chain().lift("box").run(); chain().wrapIn("box", { kind }).run(); } };
  const align = (kind) => { if (kind === "left") { if (editor.isActive("box") && !inBox("dropcap")) chain().lift("box").run(); } else toggleBox(kind); };
  const pull = () => { if (editor.isActive("blockquote", { pull: true })) chain().lift("blockquote").run(); else { if (editor.isActive("blockquote")) chain().lift("blockquote").run(); chain().wrapIn("blockquote", { pull: true }).run(); } };
  const quote = () => { if (editor.isActive("blockquote", { pull: false })) chain().lift("blockquote").run(); else { if (editor.isActive("blockquote")) chain().lift("blockquote").run(); chain().wrapIn("blockquote", { pull: false }).run(); } };
  const poem = () => { if (editor.isActive("poem")) chain().setNode("paragraph").run(); else chain().setNode("poem").run(); };

  // Pictures: the page names where to upload (data-upload). The browser redraws the picture at most
  // 1600 px on its long side as WebP (JPEG where WebP can't be made), which also drops camera data
  // such as GPS. A caption is required; the credit is optional. Double-click a picture to edit them.
  const uploadUrl = ta.dataset.upload || "";
  async function shrink(file) {
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    if (bmp.close) bmp.close();
    const webp = await new Promise((r) => c.toBlob(r, "image/webp", 0.85));
    if (webp && webp.type === "image/webp") return webp;
    return await new Promise((r) => c.toBlob(r, "image/jpeg", 0.85));
  }
  const askCaption = (cap, cr) => {
    const caption = window.prompt("Caption (required): what the picture shows", cap || "");
    if (caption === null || !caption.trim()) return null;
    const credit = window.prompt("Photo credit (optional), for example: Photo: Lal Thang", cr || "");
    return { caption: caption.trim().slice(0, 300), credit: (credit || "").trim().slice(0, 120) };
  };
  async function uploadFile(f, at) {
    if (!uploadUrl) return;
    if (!/^image\/(jpeg|png|webp)$/.test(f.type)) { window.alert("Choose a JPEG, PNG or WebP picture."); return; }
    if (f.size > 25 * 1024 * 1024) { window.alert("That picture is over 25 MB. Choose a smaller one."); return; }
    const words = askCaption("", "");
    if (!words) return;
    status.textContent = "Uploading the picture…";
    try {
      const blob = await shrink(f);
      if (!blob) throw new Error("could not read the picture");
      const r = await fetch(uploadUrl, { method: "POST", credentials: "same-origin", headers: { "content-type": blob.type }, body: blob });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.id) throw new Error(j.error || `error ${r.status}`);
      const node = { type: "figure", attrs: { id: j.id, caption: words.caption, credit: words.credit } };
      if (typeof at === "number") editor.chain().focus().insertContentAt(at, node).run(); else chain().insertContent(node).run();
    } catch (e) {
      window.alert(`The picture could not be uploaded (${e.message}). Please try again.`);
    } finally {
      counts(text());
    }
  }
  function pickImage() {
    if (!uploadUrl) return;
    const input = h("input", { type: "file", accept: "image/jpeg,image/png,image/webp" });
    input.addEventListener("change", () => { const f = input.files && input.files[0]; if (f) uploadFile(f); });
    input.click();
  }
  // Text copied from an old piece or a WhatsApp message keeps its markers (*bold*, # Heading, >> pull
  // quote, :::poem …): plain pasted text that uses them is read as formatting, not as raw stars.
  const MARKERS = /(^|\n)\s*(#{1,3} |>>? |[-*] |\d+\. |:::|\||\*\*\*|---)|(^|[\s(])[*_~][^\s*_~][^\n]*?[^\s][*_~](?=$|[\s.,;:!?)])|\[[^\]\n]+\]\((?:https?:|mailto:)|\[\^\w+\]|\^\^\S/;
  editor.setOptions({
    editorProps: {
      ...editor.options.editorProps,
      handleDoubleClickOn: (view, pos, node) => {
        if (node.type.name !== "figure" || !editor.isEditable) return false;
        const words = askCaption(node.attrs.caption, node.attrs.credit);
        if (words) view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...words }));
        return true;
      },
      handlePaste: (view, event) => {
        const dt = event.clipboardData;
        if (!dt) return false;
        const file = [...(dt.files || [])].find((f) => /^image\//.test(f.type));
        if (file && uploadUrl) { event.preventDefault(); uploadFile(file); return true; }
        const html = dt.getData("text/html"), plain = dt.getData("text/plain");
        if (!html && plain && window.Marks && MARKERS.test(plain) && !editor.isActive("codeBlock")) {
          event.preventDefault();
          editor.chain().focus().insertContent(window.Marks.renderMarks(plain, { block: true })).run();
          return true;
        }
        return false;
      },
      handleDrop: (view, event, _slice, moved) => {
        if (moved || !uploadUrl) return false;
        const file = [...((event.dataTransfer && event.dataTransfer.files) || [])].find((f) => /^image\//.test(f.type));
        if (!file) return false;
        event.preventDefault();
        const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
        uploadFile(file, at ? at.pos : undefined);
        return true;
      },
    },
  });

  const b = (t) => h("b", null, t);
  const tableTools = h("span", { class: "desk-tabletools", hidden: true },
    btn(h("span", null, "+ Row"), "Add a row below", () => chain().addRowAfter().run()),
    btn(h("span", null, "+ Col"), "Add a column to the right", () => chain().addColumnAfter().run()),
    btn(h("span", null, "− Row"), "Delete this row", () => chain().deleteRow().run()),
    btn(h("span", null, "− Col"), "Delete this column", () => chain().deleteColumn().run()),
    btn(h("span", null, "Delete table"), "Delete the table", () => chain().deleteTable().run()));

  bar.append(
    style, sep(),
    btn(b("B"), `Bold (${MOD}B)`, () => chain().toggleBold().run(), { active: () => editor.isActive("bold") }),
    btn(h("i", null, "I"), `Italic (${MOD}I)`, () => chain().toggleItalic().run(), { active: () => editor.isActive("italic") }),
    btn(h("s", null, "S"), "Strikethrough", () => chain().toggleStrike().run(), { active: () => editor.isActive("strike") }),
    btn(h("span", { class: "sc" }, "Sc"), "Small caps", () => chain().toggleMark("smallCaps").run(), { active: () => editor.isActive("smallCaps") }),
    btn(h("span", null, "x", h("sup", null, "2")), "Superscript", () => chain().toggleSuperscript().run(), { active: () => editor.isActive("superscript") }),
    btn(h("code", null, "M"), "Monospace", () => chain().toggleCode().run(), { active: () => editor.isActive("code") }),
    sep(),
    btn("link", `Link (${MOD}K)`, link, { active: () => editor.isActive("link") }),
    btn(h("span", null, "¹"), "Footnote", footnote),
    sep(),
    btn("quote", "Quote", quote, { active: () => editor.isActive("blockquote", { pull: false }) }),
    btn(h("span", { class: "desk-pullicon" }, "“"), "Pull quote", pull, { active: () => editor.isActive("blockquote", { pull: true }) }),
    btn("ul", "Bullet list", () => chain().toggleBulletList().run(), { active: () => editor.isActive("bulletList") }),
    btn("ol", "Numbered list", () => chain().toggleOrderedList().run(), { active: () => editor.isActive("orderedList") }),
    btn("hr", "Section break", () => chain().setHorizontalRule().run()),
    sep(),
    btn("left", "Align left", () => align("left"), { active: () => !editor.isActive("box") }),
    btn("center", "Centre", () => align("center"), { active: () => inBox("center") }),
    btn("right", "Align right", () => align("right"), { active: () => inBox("right") }),
    btn(h("span", { class: "desk-poemicon" }, "Poem"), "Poem block: every line and blank line kept", poem, { active: () => editor.isActive("poem") }),
    btn(h("span", { class: "desk-dropicon" }, "A"), "Drop cap on the first letter", () => toggleBox("dropcap"), { active: () => inBox("dropcap") }),
    btn("table", "Insert a table", () => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()),
    uploadUrl ? btn("image", "Insert a picture with a caption", pickImage) : "",
    tableTools,
    sep(),
    btn("undo", `Undo (${MOD}Z)`, () => chain().undo().run()),
    btn("redo", `Redo (${MOD}Y)`, () => chain().redo().run()),
    btn("clear", "Clear formatting", () => chain().unsetAllMarks().clearNodes().run()),
    h("span", { class: "desk-grow" }),
    btn("find", `Find and replace (${MOD}F)`, () => openFind()),
    btn("eye", "Preview as published", () => preview()),
    btn(h("span", { class: "desk-help" }, "?"), "Shortcuts and formats", () => help()),
    btn("full", "Full-screen writing (Esc to leave)", () => full(!wrap.classList.contains("full")), { active: () => wrap.classList.contains("full") }),
  );

  function refresh() {
    for (const [el, on] of buttons) el.classList.toggle("on", !!on());
    style.value = [1, 2, 3].find((l) => editor.isActive("heading", { level: l })) ? String([1, 2, 3].find((l) => editor.isActive("heading", { level: l }))) : "p";
    tableTools.hidden = !editor.isActive("table");
  }

  // ── Desk tools.
  function counts(t) {
    const words = countWords(window.Marks ? window.Marks.plainMarks(t) : t);
    status.textContent = `${words.toLocaleString()} ${words === 1 ? "word" : "words"} · ${Math.max(1, Math.round(words / 220))} min read`;
  }
  let backupTimer = 0;
  function backup(t) {
    clearTimeout(backupTimer);
    backupTimer = setTimeout(() => { try { localStorage.setItem(key, JSON.stringify({ t, at: Date.now() })); } catch (e) { /* storage blocked */ } }, 800);
  }
  function offerRestore() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(key) || "null"); } catch (e) { saved = null; }
    if (!saved || typeof saved.t !== "string" || Date.now() - saved.at > 7 * 864e5 || saved.t.trim() === text().trim() || !saved.t.trim()) return;
    const note = h("div", { class: "desk-restore" },
      h("span", null, `An unsaved copy from ${new Date(saved.at).toLocaleString()} was found on this device.`),
      h("button", { type: "button", on: { click: () => { ta.value = saved.t; push(); note.remove(); } } }, "Restore it"),
      h("button", { type: "button", on: { click: () => { try { localStorage.removeItem(key); } catch (e) { /* blocked */ } note.remove(); } } }, "Discard"));
    wrap.prepend(note);
  }

  const findIn = h("input", { type: "search", placeholder: "Find", "aria-label": "Find" });
  const repIn = h("input", { type: "text", placeholder: "Replace with", "aria-label": "Replace with" });
  const found = h("span", { class: "desk-found" });
  function matches() {
    const q = findIn.value;
    const out = [];
    if (!q) return out;
    const ql = q.toLocaleLowerCase();
    editor.state.doc.descendants((n, pos) => {
      if (!n.isText) return;
      const s = n.text.toLocaleLowerCase();
      for (let i = s.indexOf(ql); i >= 0; i = s.indexOf(ql, i + ql.length)) out.push({ from: pos + i, to: pos + i + q.length });
    });
    return out;
  }
  function next() {
    const ms = matches();
    found.textContent = findIn.value ? `${ms.length} found` : "";
    if (!ms.length) return;
    const at = editor.state.selection.to;
    const m = ms.find((x) => x.from >= at) || ms[0];
    editor.chain().focus().setTextSelection(m).scrollIntoView().run();
  }
  function replaceOne() {
    const { from, to } = editor.state.selection;
    const ms = matches();
    if (ms.some((m) => m.from === from && m.to === to)) editor.chain().focus().insertContentAt({ from, to }, repIn.value).run();
    next();
  }
  function replaceAll() {
    const ms = matches();
    if (!ms.length) return;
    const tr = editor.state.tr;
    for (const m of ms.reverse()) tr.insertText(repIn.value, m.from, m.to);
    editor.view.dispatch(tr);
    found.textContent = `${ms.length} replaced`;
  }
  findIn.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); next(); } if (e.key === "Escape") closeFind(); });
  findIn.addEventListener("input", () => { found.textContent = findIn.value ? `${matches().length} found` : ""; });
  findBar.append(findIn, repIn,
    h("button", { type: "button", on: { click: next } }, "Next"),
    h("button", { type: "button", on: { click: replaceOne } }, "Replace"),
    h("button", { type: "button", on: { click: replaceAll } }, "Replace all"),
    found,
    h("button", { type: "button", class: "desk-x", "aria-label": "Close find", on: { click: () => closeFind() } }, "×"));
  function openFind() { findBar.hidden = false; const sel = editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to); if (sel && sel.length < 80) findIn.value = sel; findIn.focus(); findIn.select(); }
  function closeFind() { findBar.hidden = true; found.textContent = ""; editor.commands.focus(); }

  function full(on) {
    wrap.classList.toggle("full", on);
    document.documentElement.classList.toggle("desk-full-open", on);
    refresh();
    editor.commands.focus();
  }
  function preview() {
    const shut = () => { box.remove(); document.removeEventListener("keydown", esc); };
    const esc = (e) => { if (e.key === "Escape") shut(); };
    const body = h("div", { class: "wbody desk-pv-body" });
    body.innerHTML = window.Marks ? window.Marks.renderMarks(text(), { block: true }) : "";
    const box = h("div", { class: "desk-pv", role: "dialog", "aria-modal": "true", "aria-label": "Preview as published", on: { click: (e) => { if (e.target === box) shut(); } } },
      h("div", { class: "desk-pv-card" }, h("div", { class: "desk-pv-top" }, h("span", null, "Preview as published"), h("button", { type: "button", on: { click: shut } }, "Close")), body));
    document.body.append(box);
    document.addEventListener("keydown", esc);
    box.querySelector("button").focus();
  }

  function help() {
    const rows = [
      ["Bold, italic", `${MOD}B, ${MOD}I`], ["Link", `${MOD}K`], ["Heading 1, 2, 3", `${MOD}Alt+1, 2, 3`], ["Paragraph", `${MOD}Alt+0`],
      ["Undo, redo", `${MOD}Z, ${MOD}Y`], ["Find and replace", `${MOD}F`], ["Leave full screen", "Esc"],
      ["Start a heading", "type # and a space"], ["Bullet list", "type - and a space"], ["Numbered list", "type 1. and a space"],
      ["Quote", "type > and a space"], ["Section break", "type --- on its own line"], ["New line in a poem", "Enter"],
      ["Picture", uploadUrl ? "button, paste or drag a photo in" : "not on this page"], ["Edit a caption", "double-click the picture"],
    ];
    const shut = () => { box.remove(); document.removeEventListener("keydown", esc); editor.commands.focus(); };
    const esc = (e) => { if (e.key === "Escape") shut(); };
    const box = h("div", { class: "desk-pv", role: "dialog", "aria-modal": "true", "aria-label": "Shortcuts and formats", on: { click: (e) => { if (e.target === box) shut(); } } },
      h("div", { class: "desk-pv-card desk-help-card" },
        h("div", { class: "desk-pv-top" }, h("span", null, "Shortcuts and formats"), h("button", { type: "button", on: { click: shut } }, "Close")),
        h("dl", { class: "desk-keys" }, ...rows.flatMap(([a, k]) => [h("dt", null, a), h("dd", null, k)])),
        h("p", { class: "desk-help-note" }, "Pasting from Word, Google Docs or a web page keeps headings, bold, italics, lists, links and tables, and drops colours and fonts. Text with WhatsApp-style markers (*bold*, _italic_) is read as formatting.")));
    document.body.append(box);
    document.addEventListener("keydown", esc);
    box.querySelector("button").focus();
  }

  surface.addEventListener("keydown", (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === "k") { e.preventDefault(); link(); }
    else if (mod && e.key.toLowerCase() === "f") { e.preventDefault(); openFind(); }
    else if (e.key === "Escape" && wrap.classList.contains("full")) full(false);
  });

  counts(text());
  refresh();
  offerRestore();
  ta.__desk = editor;
  return editor;
}

function scan(root) {
  if (!root.querySelectorAll) return;
  if (root.matches && root.matches('textarea[data-editor="desk"]')) mount(root);
  root.querySelectorAll('textarea[data-editor="desk"]').forEach(mount);
}
function start() {
  scan(document);
  new MutationObserver((ms) => { for (const m of ms) m.addedNodes.forEach((n) => { if (n.nodeType === 1) scan(n); }); }).observe(document.body, { childList: true, subtree: true });
}
window.Desk = { mount, serialize };
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
