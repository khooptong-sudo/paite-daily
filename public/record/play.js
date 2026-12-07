// The player on /oral/<id>: plays the parts one after the other and jumps to a time mark (#t=<seconds>) across parts.
import { locate, parseT, fmtTime } from "./oralcore.js";

const box = document.getElementById("oral");
const audio = document.getElementById("oral-audio");
const where = document.getElementById("oral-where");
const segs = JSON.parse(box.dataset.oral).segs;
const durations = segs.map((s) => s.ms);
let at = 0, pending = 0;

function load(i, offsetMs, play) {
  at = i; pending = offsetMs;
  audio.src = segs[i].url;
  audio.load();
  if (play) audio.play().catch(() => {});
}
audio.addEventListener("loadedmetadata", () => { if (pending) { audio.currentTime = pending / 1000; pending = 0; } });
audio.addEventListener("ended", () => { if (at + 1 < segs.length) load(at + 1, 0, true); });
audio.addEventListener("timeupdate", () => {
  const before = durations.slice(0, at).reduce((a, b) => a + b, 0);
  where.textContent = fmtTime(before + audio.currentTime * 1000);
});
function jump(sec, play) {
  const p = locate(durations, sec * 1000);
  if (p) load(p.n - 1, p.offsetMs, play);
}
if (segs.length) {
  const t = parseT(location.hash);
  load(0, 0, false);
  if (t !== null) jump(t, false);
}
addEventListener("hashchange", () => { const t = parseT(location.hash); if (t !== null) jump(t, true); });
box.addEventListener("click", (e) => {
  const a = e.target.closest && e.target.closest("a[data-t]");
  if (a) { e.preventDefault(); history.replaceState(null, "", "#t=" + a.dataset.t); jump(Number(a.dataset.t), true); }
});
