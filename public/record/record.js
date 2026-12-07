// The recording page. Records in segments (each a complete playable file), saves each to IndexedDB first,
// then sends it in the background. The queue, clock and mark logic is in oralcore.js (tested in vitest).
import * as core from "./oralcore.js";
import { PROMPTS, CHOICES, NAME_WORDS, CONSENT_INTRO } from "./prompts.js";

const $ = (id) => document.getElementById(id);
const say = (msg, bad) => { $("status").textContent = msg || ""; $("status").className = "status" + (bad ? " err" : ""); };
const show = (...ids) => { for (const s of ["gate", "form", "consent", "live", "done"]) $(s).hidden = !ids.includes(s); };
const el = (tag, text, cls) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; if (cls) n.className = cls; return n; };
const both = (b) => { const f = document.createDocumentFragment(); f.append(el("span", b.pck), el("span", b.en, "en")); return f; };
const MIMES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];

// ---- IndexedDB: "recs" (one per recording) and "segs" (one per part, with its audio until the site confirms it)
let dbp = null;
const db = () => dbp || (dbp = new Promise((res, rej) => {
  const o = indexedDB.open("paite-oral", 1);
  o.onupgradeneeded = () => { o.result.createObjectStore("recs", { keyPath: "id" }); o.result.createObjectStore("segs", { keyPath: "key" }).createIndex("rec", "recId"); };
  o.onsuccess = () => res(o.result); o.onerror = () => rej(o.error);
}));
const tx = async (store, mode, fn) => { const d = await db(); return new Promise((res, rej) => { const t = d.transaction(store, mode); const r = fn(t.objectStore(store)); t.oncomplete = () => res(r && r.result); t.onerror = () => rej(t.error); }); };
const put = (store, v) => tx(store, "readwrite", (s) => s.put(v));
const del = (store, k) => tx(store, "readwrite", (s) => s.delete(k));
const allRecs = () => tx("recs", "readonly", (s) => s.getAll());
const segsOf = (recId) => tx("segs", "readonly", (s) => s.index("rec").getAll(recId));

// ---- Sending
const hex = (buf) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");
let pumping = false, signedOut = false;
async function pump() {
  if (pumping) return;
  pumping = true;
  try {
    for (const rec of await allRecs()) {
      for (let seg; (seg = core.nextToSend(await segsOf(rec.id), Date.now()));) {
        let reply = null;
        try {
          const r = await fetch(`/write/api/oral/${rec.id}/seg/${seg.n}`, { method: "PUT", headers: { "content-type": seg.mime, "X-Sha256": seg.sha256, "X-Duration": String(seg.durationMs) }, body: seg.blob });
          if (r.status === 401) { signedOut = true; return; }
          reply = r.ok ? await r.json() : null;
        } catch { /* offline: try again later */ }
        const next = reply ? core.confirmed(seg, reply.sha256) : core.failed(seg, Date.now());
        // Only now, with the same SHA-256 back from the site, does the audio leave the phone.
        await put("segs", next.sent ? { ...next, blob: null } : next);
        drawProgress();
        if (!next.sent) break;
      }
      const segs = await segsOf(rec.id);
      if (rec.closed && segs.length && segs.every((s) => s.sent)) {
        try {
          const r = await fetch(`/write/api/oral/${rec.id}/done`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ segments: segs.length, durationMs: Math.max(1, Math.round(rec.durationMs)), marks: rec.marks }) });
          if (r.ok) {
            for (const s of segs) await del("segs", s.key);
            await del("recs", rec.id);
            if (live && live.id === rec.id) { live = null; $("done-text").textContent = "The recording is on the site. A reviewer will listen to it before anyone else can."; show("done"); }
          }
        } catch { /* later */ }
      }
    }
  } finally { pumping = false; drawProgress(); }
}
async function drawProgress() {
  const all = await allRecs();
  const list = $("resume-list");
  list.textContent = "";
  let sentence = "";
  for (const rec of all) {
    const p = core.progress(await segsOf(rec.id));
    sentence = p.text;
    const li = el("li", `${new Date(rec.startedAt).toLocaleString()}: ${p.text}${rec.closed ? "" : " (not finished)"}`);
    if (!rec.closed && !(live && live.id === rec.id)) {
      const b = el("button", "Finish with what was saved"); b.type = "button";
      b.onclick = async () => { const segs = await segsOf(rec.id); await put("recs", { ...rec, closed: true, durationMs: segs.reduce((n, s) => n + s.durationMs, 0) }); pump(); };
      li.append(" ", b);
    }
    list.append(li);
  }
  $("resume").hidden = !all.length;
  $("sending").textContent = live ? sentence : "";
}

// ---- Form and consent
let choice = "open", live = null;
for (const c of CHOICES) {
  const l = el("label", undefined, "check"), r = el("input"); r.type = "radio"; r.name = "choice"; r.value = c.value; r.checked = c.value === "open";
  r.onchange = () => { choice = c.value; };
  const t = el("span"); t.append(both(c)); l.append(r, t); $("choices").append(l);
}
$("name-show").append(both(NAME_WORDS.show)); $("name-hide").append(both(NAME_WORDS.hide));
$("consent-intro").textContent = CONSENT_INTRO.en;
$("form").onsubmit = (e) => {
  e.preventDefault();
  if (!$("agree").checked) return say("Please tick the box to say you read the consent words to the elder and they agreed.", true);
  say("");
  const c = CHOICES.find((x) => x.value === choice), n = NAME_WORDS[document.querySelector("input[name=name]:checked").value];
  const q = $("consent-words"); q.textContent = ""; q.append(both(c), both(n));
  show("consent");
};
$("back").onclick = () => show("form");

// ---- Recording
let stream = null, clock = core.newClock(), marks = [], cur = null, segN = 0, wake = null, tick = null, mime = "", saving = [];
const now = () => Date.now();
const elapsed = () => core.elapsed(clock, now());

function startSegment() {
  const mr = new MediaRecorder(stream, { mimeType: mime }), chunks = [], info = { mr, chunks, n: ++segN, startMs: elapsed(), endMs: 0 };
  mr.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  mr.onstop = () => saving.push(saveSegment(info));
  mr.start(1000);
  return info;
}
async function saveSegment(info) {
  const blob = new Blob(info.chunks, { type: mime.split(";")[0] });
  if (!blob.size) return;
  const sha = hex(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()));
  // Saved on the phone first; the upload loop sends it.
  await put("segs", { ...core.newItem(live.id, info.n, sha), key: `${live.id}:${info.n}`, blob, mime: blob.type, durationMs: Math.max(0, Math.round(info.endMs - info.startMs)) });
  pump();
}
const endSegment = (info) => { info.endMs = elapsed(); if (info.mr.state !== "inactive") info.mr.stop(); };
async function keepAwake() { try { if (navigator.wakeLock && !wake) { wake = await navigator.wakeLock.request("screen"); wake.onrelease = () => { wake = null; }; } } catch { /* not allowed: the screen may lock */ } }
document.addEventListener("visibilitychange", () => { if (live && !document.hidden && clock.since !== null) keepAwake(); });

const saveRec = (extra) => put("recs", { ...live, marks, ...extra });
function drawMarks() {
  const ul = $("marks"); ul.textContent = "";
  for (const m of marks.slice(-5).reverse()) ul.append(el("li", `${core.fmtTime(m.ms)}  ${m.label}`));
}
function addMark(label) { marks = core.addMark(marks, elapsed(), label); drawMarks(); saveRec({}); }
for (const p of PROMPTS) {
  const b = el("button"); b.type = "button"; b.append(both(p));
  b.onclick = () => addMark(`${p.pck} · ${p.en}`);
  $("prompts").append(b);
}
$("mark").onclick = () => { addMark($("mark-text").value); $("mark-text").value = ""; };

$("start").onclick = async () => {
  if (!window.MediaRecorder || !navigator.mediaDevices) return say("This browser cannot record. Please use Chrome or Safari.", true);
  mime = MIMES.find((m) => MediaRecorder.isTypeSupported(m)) || "";
  $("start").disabled = true;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false } });
  } catch { $("start").disabled = false; return say("The microphone is not allowed. Allow it in the browser settings and try again.", true); }
  let id;
  try {
    const r = await fetch("/write/api/oral", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
      speakerName: $("speakerName").value, clan: $("clan").value, village: $("village").value, birthYear: $("birthYear").value, place: $("place").value, language: $("language").value,
      consent: choice, showName: document.querySelector("input[name=name]:checked").value === "show", agree: $("agree").checked }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.message || (r.status === 401 ? "Please sign in again." : "The site could not start the recording."));
    id = j.id;
  } catch (e) {
    stream.getTracks().forEach((t) => t.stop()); $("start").disabled = false;
    return say(e.message === "Failed to fetch" ? "No connection. You need one to start; after that it can go on without." : e.message, true);
  }
  say("");
  live = { id, startedAt: now(), closed: false };
  clock = core.startClock(core.newClock(), now()); segN = 0; saving = [];
  marks = core.addMark([], 0, core.CONSENT_LABEL);
  await saveRec({});
  cur = startSegment(); keepAwake(); drawMarks(); show("live");
  $("state").textContent = "Recording"; $("pause").textContent = "Pause";
  tick = setInterval(() => {
    const ms = elapsed();
    $("timer").textContent = core.fmtTime(ms);
    if (core.shouldStop(ms)) return finish();
    if (clock.since !== null && core.shouldRotate(cur.startMs, ms)) { const old = cur; cur = startSegment(); endSegment(old); }
  }, 250);
};
$("pause").onclick = () => {
  if (clock.since !== null) { clock = core.pauseClock(clock, now()); cur.mr.pause(); $("pause").textContent = "Resume"; $("state").textContent = "Paused"; }
  else { clock = core.startClock(clock, now()); cur.mr.resume(); keepAwake(); $("pause").textContent = "Pause"; $("state").textContent = "Recording"; }
};
async function finish() {
  clearInterval(tick);
  const total = elapsed();
  clock = core.pauseClock(clock, now());
  endSegment(cur);
  stream.getTracks().forEach((t) => t.stop());
  if (wake) { wake.release().catch(() => {}); wake = null; }
  await new Promise((r) => setTimeout(r, 300));
  await Promise.all(saving);
  await saveRec({ closed: true, durationMs: total });
  $("done-text").textContent = "Saved on this phone. Sending now. Keep this page open until it says everything is sent.";
  show("done"); live = { ...live, closed: true };
  pump();
  const wait = setInterval(async () => { if (!(await allRecs()).length) { clearInterval(wait); $("done-text").textContent = "Everything is sent. A reviewer will listen to it before anyone else can."; } else { drawProgress(); $("done-text").textContent = ($("sending").textContent || "Sending") + ". Keep this page open."; } }, 3000);
}
$("stop").onclick = () => { if (confirm("Stop the recording?")) finish(); };
addEventListener("beforeunload", (e) => { if (live && !live.closed) { e.preventDefault(); e.returnValue = ""; } });

// ---- Start: signed in? Then pick up anything still unsent.
(async () => {
  let me;
  try { me = await fetch("/write/api/me"); } catch { me = null; }
  if (me && me.status === 401) { show("gate"); return; }
  show("form");
  drawProgress().then(pump);
  setInterval(() => { if (!signedOut) pump(); }, 5000);
})();
