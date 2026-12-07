// The recorder's pure logic (no browser objects), so test/oral.test.ts can run it: the clock, time marks,
// segment boundaries, and the queue of finished segments waiting to be sent. record.js uses it.

export const SEGMENT_MS = 5 * 60 * 1000; // a new complete file every 5 minutes
export const MAX_MS = 90 * 60 * 1000;
export const CONSENT_LABEL = "Consent";

/** "12:30", or "1:02:03" from one hour. */
export function fmtTime(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const two = (n) => String(n).padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(r)}` : `${m}:${two(r)}`;
}

// The clock counts only time spent recording: pausing stops it.
export const newClock = () => ({ before: 0, since: null });
export const startClock = (c, now) => (c.since === null ? { before: c.before, since: now } : c);
export const pauseClock = (c, now) => (c.since === null ? c : { before: c.before + (now - c.since), since: null });
export const elapsed = (c, now) => c.before + (c.since === null ? 0 : now - c.since);

/** The marks with one more, in time order. Labels are trimmed to 120 characters. */
export function addMark(marks, ms, label) {
  const m = { ms: Math.max(0, Math.round(ms)), label: String(label || "").trim().slice(0, 120) };
  return [...marks, m].sort((a, b) => a.ms - b.ms);
}

/** True when the current segment has run its 5 minutes and a new one should start. */
export const shouldRotate = (segStartMs, nowMs) => nowMs - segStartMs >= SEGMENT_MS;
export const shouldStop = (nowMs) => nowMs >= MAX_MS;

/** [{n, startMs, endMs}] from each segment's length (n counts from 1). */
export function segmentRanges(durations) {
  let at = 0;
  return durations.map((d, i) => { const r = { n: i + 1, startMs: at, endMs: at + d }; at += d; return r; });
}

/** Which segment holds this time, and how far into it. Past the end: the last segment's end. */
export function locate(durations, ms) {
  const rs = segmentRanges(durations);
  if (!rs.length) return null;
  const t = Math.max(0, ms);
  const r = rs.find((x) => t < x.endMs) || rs[rs.length - 1];
  return { n: r.n, offsetMs: Math.min(Math.max(0, t - r.startMs), r.endMs - r.startMs) };
}

/** Seconds from a locator like "12:30" or "1:02:03", or null. */
export function parseTime(text) {
  const m = /^(?:(\d{1,2}):)?(\d{1,3}):(\d\d)$/.exec(text || "");
  return m ? Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
}

/** Seconds from a "#t=750" fragment, or null. */
export function parseT(hash) {
  const m = /^#?t=(\d{1,6})$/.exec(hash || "");
  return m ? Number(m[1]) : null;
}

// ---- The queue. An item: { recId, n, sha256, sent, tries, nextTryAt }. It is deleted from the phone only
// when the server's reply carries the same SHA-256 (canDelete).
export const newItem = (recId, n, sha256) => ({ recId, n, sha256, sent: false, tries: 0, nextTryAt: 0 });

/** The next item to send: the lowest part number that is due and not yet confirmed. */
export function nextToSend(queue, now) {
  return queue.filter((q) => !q.sent && q.nextTryAt <= now).sort((a, b) => a.recId - b.recId || a.n - b.n)[0] || null;
}
/** A failed try: wait 2, 4, 8 ... seconds, at most one minute. */
export const failed = (item, now) => ({ ...item, tries: item.tries + 1, nextTryAt: now + Math.min(60_000, 2 ** (item.tries + 1) * 1000) });
/** The server confirmed this part: sent only if its hash is the one we computed. */
export const confirmed = (item, serverSha) => (canDelete(item, serverSha) ? { ...item, sent: true, tries: 0 } : item);
export const canDelete = (item, serverSha) => typeof serverSha === "string" && serverSha === item.sha256;

/** "3 of 7 parts sent" */
export function progress(queue) {
  const total = queue.length, sent = queue.filter((q) => q.sent).length;
  return { sent, total, done: total > 0 && sent === total, text: `${sent} of ${total} ${total === 1 ? "part" : "parts"} sent` };
}
