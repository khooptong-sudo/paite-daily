// Vite turns a "?raw" import into the file's text. Tests use it to read the static pages.
declare module "*?raw" {
  const text: string;
  export default text;
}

// The recorder's pure logic is plain JavaScript that the browser loads; tests import it directly.
declare module "*/record/oralcore.js" {
  type Item = { recId: number; n: number; sha256: string; sent: boolean; tries: number; nextTryAt: number };
  type Clock = { before: number; since: number | null };
  export const SEGMENT_MS: number, MAX_MS: number, CONSENT_LABEL: string;
  export function fmtTime(ms: number): string;
  export function newClock(): Clock;
  export function startClock(c: Clock, now: number): Clock;
  export function pauseClock(c: Clock, now: number): Clock;
  export function elapsed(c: Clock, now: number): number;
  export function addMark(marks: { ms: number; label: string }[], ms: number, label: string): { ms: number; label: string }[];
  export function shouldRotate(segStartMs: number, nowMs: number): boolean;
  export function shouldStop(nowMs: number): boolean;
  export function segmentRanges(durations: number[]): { n: number; startMs: number; endMs: number }[];
  export function locate(durations: number[], ms: number): { n: number; offsetMs: number } | null;
  export function parseTime(text: string): number | null;
  export function parseT(hash: string): number | null;
  export function newItem(recId: number, n: number, sha256: string): Item;
  export function nextToSend(queue: Item[], now: number): Item | null;
  export function failed(item: Item, now: number): Item;
  export function confirmed(item: Item, serverSha: unknown): Item;
  export function canDelete(item: Item, serverSha: unknown): boolean;
  export function progress(queue: Item[]): { sent: number; total: number; done: boolean; text: string };
}
declare module "*/record/prompts.js" {
  export const PROMPTS: { pck: string; en: string }[];
  export const CHOICES: { value: string; pck: string; en: string }[];
  export const NAME_WORDS: Record<"show" | "hide", { pck: string; en: string }>;
  export const CONSENT_INTRO: { pck: string; en: string };
}
