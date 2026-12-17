import { initWasm, Resvg } from "@resvg/resvg-wasm";
import wasm from "@resvg/resvg-wasm/index_bg.wasm";
import youngLatin from "./fonts/youngserif-latin.ttf";
import youngExt from "./fonts/youngserif-latin-ext.ttf";
import interLatin from "./fonts/inter-latin.ttf";
import interExt from "./fonts/inter-latin-ext.ttf";
import { esc } from "./contributors";
import { wordCard } from "./dictionarypage";
import type { Env } from "./types";

// Share pictures for word pages: GET /og/word/<slug>.png, 1200 x 630, drawn as an SVG and turned into a PNG by resvg (wasm).

const W = 1200, H = 630, BAND = 92, LEFT = BAND + 64, MAXW = W - LEFT - 64;

let ready: Promise<void> | undefined;
const init = () => (ready ??= initWasm(wasm).catch((e) => { ready = undefined; throw e; }));

/** Greedy word wrap by estimated width; a word is never split. Past maxLines the last line ends with an ellipsis. */
function wrap(text: string, perLine: number, maxLines: number): { lines: string[]; over: boolean } {
  const lines: string[] = [];
  let cur = "";
  for (const w of text.split(/\s+/).filter(Boolean)) {
    if (cur && (cur + " " + w).length > perLine) { lines.push(cur); cur = w; } else cur = cur ? cur + " " + w : w;
  }
  if (cur) lines.push(cur);
  if (lines.length <= maxLines) return { lines, over: false };
  const kept = lines.slice(0, maxLines);
  let last = kept[maxLines - 1];
  while (last.length > perLine - 1 && last.includes(" ")) last = last.slice(0, last.lastIndexOf(" "));
  kept[maxLines - 1] = last.replace(/[\s,;.:]+$/, "") + "…";
  return { lines: kept, over: true };
}

/** The picture as an SVG string. band is a data: URI of the woven band (or none), bandH its height in px. */
export function wordSvg(card: { head: string; label: string; senses: string[] }, band = "", bandH = 0): string {
  const clean = (t: string) => t.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "");
  const head = clean(card.head), toPaite = card.label.startsWith("English");
  // Headword: the largest size from 110 px down that fits in two lines of the content width.
  let size = 110, hw = wrap(head, Math.floor(MAXW / (size * 0.56)), 2);
  while ((hw.over || hw.lines.some((l) => l.length * size * 0.56 > MAXW)) && size > 40) { size -= 6; hw = wrap(head, Math.floor(MAXW / (size * 0.56)), 2); }
  const sensesText = clean(card.senses.slice(0, 2).join("; "));
  const sn = wrap(sensesText, Math.floor(MAXW / (40 * 0.54)), 2);
  // One block (label, headword, senses) centred between the top and the footer, so the card has no empty middle.
  const lh = Math.round(size * 1.12), sl = 54;
  const blockH = 24 + 36 + Math.round(size * 0.82) + (hw.lines.length - 1) * lh + (sn.lines.length ? 100 + (sn.lines.length - 1) * sl : 0) + 30;
  const top = Math.max(56, Math.round((520 - blockH) / 2) + 40);
  let y = top + 24;
  // The direction label: Inter has no arrow glyph, so the arrow is a path. 93 and 144 px are the drawn widths of PAITE and ENGLISH.
  const [l, r, lw] = toPaite ? ["ENGLISH", "PAITE", 144] : ["PAITE", "ENGLISH", 93];
  const lab = (t: string, x: number) => `<text x="${x}" y="${y}" font-family="Inter" font-weight="600" font-size="28" letter-spacing="4" fill="#7a7468">${t}</text>`;
  const ax = LEFT + lw + 18;
  const parts = [lab(l, LEFT), `<path d="M${ax} ${y - 10}h26m-9 -8l9 8l-9 8" fill="none" stroke="#7a7468" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`, lab(r, ax + 26 + 18)];
  y += 36 + Math.round(size * 0.82);
  for (const l of hw.lines) { parts.push(`<text x="${LEFT}" y="${y}" font-family="Young Serif" font-size="${size}" fill="#1c1a16">${esc(l)}</text>`); y += lh; }
  y += 100 - lh;
  for (const l of sn.lines) { parts.push(`<text x="${LEFT}" y="${y}" font-family="Inter" font-size="40" fill="#3a362e">${esc(l)}</text>`); y += sl; }
  parts.push(`<text x="${LEFT}" y="${H - 52}" font-family="Inter" font-size="28" fill="#7a7468">paite.lamkalabs.com · Paite–English Dictionary</text>`);
  const bandSvg = band && bandH ? `<defs><pattern id="b" width="${BAND}" height="${bandH}" patternUnits="userSpaceOnUse"><image href="${band}" width="${BAND}" height="${bandH}"/></pattern></defs><rect width="${BAND}" height="${H}" fill="url(#b)"/>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="#f5f1e8"/>${bandSvg}${parts.join("")}</svg>`;
}

let bandCache: Promise<{ uri: string; h: number } | null> | undefined;
function loadBand(env: Env): Promise<{ uri: string; h: number } | null> {
  return (bandCache ??= (async () => {
    const r = await env.ASSETS.fetch("https://assets.local/puandum-band.png");
    if (!r.ok) return null;
    const b = new Uint8Array(await r.arrayBuffer());
    if (b.length < 24 || b[1] !== 0x50) return null;
    let s = ""; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
    return { uri: "data:image/png;base64," + btoa(s), h: new DataView(b.buffer).getUint32(20) };
  })().catch(() => { bandCache = undefined; return null; }));
}

export async function renderPng(svg: string): Promise<Uint8Array> {
  await init();
  const fontBuffers = [youngLatin, youngExt, interLatin, interExt].map((f) => new Uint8Array(f));
  const r = new Resvg(svg, { font: { fontBuffers, loadSystemFonts: false, defaultFontFamily: "Inter" }, fitTo: { mode: "width", value: W } });
  try { return r.render().asPng(); } finally { r.free(); }
}

/** GET /og/word/<slug>.png */
export async function ogWord(req: Request, env: Env, rawName: string, ctx?: ExecutionContext): Promise<Response> {
  if (!rawName.endsWith(".png")) return new Response("Not found", { status: 404 });
  const url = new URL(req.url);
  const cache = typeof caches !== "undefined" ? (caches as unknown as { default?: Cache }).default : undefined;
  const key = new Request(url.origin + url.pathname);
  if (cache && ctx) {
    const hit = await cache.match(key).catch(() => undefined);
    if (hit) { const r = new Response(hit.body, hit); r.headers.set("cache-control", "public, max-age=86400"); return r; }
  }
  const card = await wordCard(env, rawName.slice(0, -4));
  if (!card) return new Response("Not found", { status: 404 });
  const band = await loadBand(env);
  const png = await renderPng(wordSvg(card, band?.uri, band?.h));
  if (cache && ctx) ctx.waitUntil(cache.put(key, new Response(png, { headers: { "content-type": "image/png", "cache-control": "public, max-age=604800" } })).catch(() => {}));
  return new Response(png, { headers: { "content-type": "image/png", "cache-control": "public, max-age=86400" } });
}
