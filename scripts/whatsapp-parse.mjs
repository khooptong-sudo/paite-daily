// Parses the .txt from WhatsApp's "Export chat" (Android or iPhone, any common date/time locale)
// into one record per message. Pure functions, no Node APIs: scripts/whatsapp-export.mjs is the CLI.
//
// What an export does NOT contain: which message a reply quoted, reactions, poll votes, or edits'
// earlier text. Threads are therefore cut by time gaps only (see assignThreads).

// Direction marks and BOM that WhatsApp sprinkles into exports (iPhone puts U+200E before system lines
// and attachments). Narrow and plain no-break spaces become ordinary spaces.
const MARKS = /[‎‏‪-‮⁦-⁩﻿]/g;
const SPACES = /[  ]/g;

// "12/01/2024, 21:05 - Name: text"        (Android)
// "[12/01/24, 9:05:33 PM] Name: text"     (iPhone)
// Separators / . - and an optional comma; 12- or 24-hour; seconds optional.
const HEADER =
  /^\[?(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4}),?\s+(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?\s*([ap])?\.?\s?(?:m\.?)?\s*(?:\]\s*|-\s+)(.*)$/i;

const SYSTEM = [
  /end-to-end encrypted/i,
  /\bcreated (this )?group\b/i,
  /\badded\b/i,
  /\bremoved\b/i,
  /\bleft$/i,
  /\bjoined using this group's invite link\b/i,
  /\bchanged (the subject|this group's|the group|their phone number|to )/i,
  /\bsecurity code (with .+ )?changed\b/i,
  /\bnow an admin\b/i,
  /\bno longer an admin\b/i,
  /\bpinned a message\b/i,
  /\bdisappearing messages\b/i,
  /\bturned (on|off) admin approval\b/i,
];

const DELETED = /^(this message was deleted|you deleted this message)\.?$/i;
const EDITED = /\s*<this message was edited>\s*$/i;
const OMITTED = /^<?(media|image|audio|video|sticker|document|gif|contact card|voice message) omitted>?$/i;
const ATTACHED_IOS = /^<attached: ([^>]+)>\s*/i;
const ATTACHED_ANDROID = /^(\S+\.\w{2,5}) \(file attached\)\s*/i;

function headerParts(line) {
  const m = HEADER.exec(line);
  if (!m) return null;
  const [, a, b, c, h, min, s, ap, rest] = m;
  return { a: +a, b: +b, c: +c, aLen: a.length, h: +h, min: +min, s: s === undefined ? null : +s, ap: ap?.toLowerCase() ?? null, rest };
}

/** Finds whether dates are day-first, month-first or year-first by looking at every header. */
export function detectDateOrder(lines) {
  let dayFirst = false, monthFirst = false;
  for (const line of lines) {
    const p = headerParts(clean(line));
    if (!p) continue;
    if (p.aLen === 4) return "ymd";
    if (p.a > 12) dayFirst = true;
    if (p.b > 12) monthFirst = true;
  }
  if (dayFirst && monthFirst) throw new Error("Dates are neither consistently day-first nor month-first");
  // Exports from India, where these groups live, are day-first; it is also the safer guess.
  return monthFirst ? "mdy" : "dmy";
}

function clean(line) {
  return line.replace(SPACES, " ");
}

function toStamp(p, order) {
  let y, mo, d;
  if (order === "ymd") [y, mo, d] = [p.a, p.b, p.c];
  else if (order === "mdy") [mo, d, y] = [p.a, p.b, p.c];
  else [d, mo, y] = [p.a, p.b, p.c];
  if (y < 100) y += 2000;
  let h = p.h;
  if (p.ap === "p" && h < 12) h += 12;
  if (p.ap === "a" && h === 12) h = 0;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || p.min > 59) return null;
  const pad = (n) => String(n).padStart(2, "0");
  return `${y}-${pad(mo)}-${pad(d)}T${pad(h)}:${pad(p.min)}${p.s === null ? "" : `:${pad(p.s)}`}`;
}

function classify(rawText, hasSender) {
  const marked = /^\s*‎/.test(rawText);
  let text = rawText.replace(MARKS, "").trim();
  let edited = false;
  if (EDITED.test(text)) {
    edited = true;
    text = text.replace(EDITED, "");
  }
  let attachment = null;
  const a = ATTACHED_IOS.exec(text) ?? ATTACHED_ANDROID.exec(text);
  if (a) {
    attachment = a[1];
    text = text.slice(a[0].length).trim();
  }
  if (attachment || OMITTED.test(text)) {
    return { kind: "media", text: OMITTED.test(text) ? "" : text, attachment, mediaType: mediaType(attachment, text), edited };
  }
  if (DELETED.test(text)) return { kind: "deleted", text: "", attachment: null, mediaType: null, edited };
  // Android system lines have no "Name: "; iPhone ones carry the group name and a leading U+200E.
  if (!hasSender || (marked && SYSTEM.some((r) => r.test(text)))) {
    return { kind: "system", text, attachment: null, mediaType: null, edited };
  }
  return { kind: "message", text, attachment: null, mediaType: null, edited };
}

function mediaType(file, text) {
  if (!file && /^<?media omitted>?$/i.test(text)) return "unknown"; // Android does not say which kind
  const s = `${file ?? ""} ${text}`.toLowerCase();
  if (/\b(audio|voice|ptt)\b|ptt-|\.(opus|m4a|mp3|aac|ogg)\b/.test(s)) return "audio";
  if (/\b(image|sticker|gif)\b|img-|stk-|photo|\.(jpe?g|png|webp|gif)\b/.test(s)) return "image";
  if (/\bvideo\b|vid-|\.(mp4|3gp|mov)\b/.test(s)) return "video";
  if (/\bdocument\b|\.(pdf|docx?|xlsx?|pptx?|txt)\b/.test(s)) return "document";
  return "other";
}

/**
 * Parses the whole export text.
 * @param {string} text  the .txt content
 * @param {{ order?: "dmy"|"mdy"|"ymd" }} [opts]  override date order detection
 * @returns {{ messages: object[], order: string, skippedLines: number }}
 */
export function parseExport(text, opts = {}) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const order = opts.order ?? detectDateOrder(lines);
  const messages = [];
  let skippedLines = 0;
  let cur = null;
  const flush = () => {
    if (!cur) return;
    const sep = cur.raw.indexOf(": ");
    const head = sep > 0 ? cur.raw.slice(0, sep) : "";
    // A sender name is short, on one line, and not itself a system sentence such as
    // 'X changed the subject to "a' (from a subject containing ": ").
    const hasSender = sep > 0 && sep <= 80 && !head.includes("\n") && !SYSTEM.some((r) => r.test(head));
    const sender = hasSender ? cur.raw.slice(0, sep).replace(MARKS, "").trim() : null;
    const c = classify(hasSender ? cur.raw.slice(sep + 2) : cur.raw, hasSender);
    messages.push({ n: messages.length + 1, at: cur.at, sender: c.kind === "system" ? null : sender, ...c, line: cur.line });
    cur = null;
  };
  lines.forEach((line, i) => {
    const p = headerParts(clean(line));
    const at = p && toStamp(p, order);
    if (at) {
      flush();
      cur = { at, raw: p.rest, line: i + 1 };
    } else if (cur) {
      cur.raw += "\n" + line;
    } else if (line.trim()) {
      skippedLines++;
    }
  });
  flush();
  return { messages, order, skippedLines };
}

const minutes = (at) => {
  const [d, t] = at.split("T");
  const [y, mo, day] = d.split("-").map(Number);
  const [h, mi] = t.split(":").map(Number);
  return Date.UTC(y, mo - 1, day, h, mi) / 60000;
};

/** Numbers conversation threads: a gap longer than gapMinutes between messages starts a new one. */
export function assignThreads(messages, gapMinutes = 60) {
  let thread = 0, last = null;
  for (const m of messages) {
    const t = minutes(m.at);
    if (last === null || t - last > gapMinutes || t < last) thread++;
    m.thread = thread;
    last = t;
  }
  return messages;
}

/**
 * Replaces sender names with "Member N" (in order of first appearance) and @-mentions of phone
 * numbers or known names in text. Returns the key so the owner can map names back privately.
 */
export function pseudonymize(messages) {
  const key = new Map();
  const alias = (name) => {
    if (!key.has(name)) key.set(name, `Member ${key.size + 1}`);
    return key.get(name);
  };
  for (const m of messages) if (m.sender) m.sender = alias(m.sender);
  const phone = (n) => /^\+?[\d\s()-]{7,}$/.test(n);
  const byDigits = new Map([...key].filter(([n]) => phone(n)).map(([n, a]) => [n.replace(/\D/g, ""), a]));
  const names = [...key.keys()].filter((n) => !phone(n)).sort((x, y) => y.length - x.length);
  for (const m of messages) {
    if (!m.text) continue;
    m.text = m.text.replace(/@\+?(\d{7,15})/g, (_, d) => (byDigits.has(d) ? `@${byDigits.get(d)}` : "@[number]"));
    for (const n of names) if (n.length >= 3) m.text = m.text.split(`@${n}`).join(`@${key.get(n)}`);
  }
  return Object.fromEntries(key);
}
