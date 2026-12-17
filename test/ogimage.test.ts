import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { fakeDeps } from "./helpers";
import { createApp } from "../src/index";
import { renderPng, wordSvg } from "../src/ogimage";

const app = createApp(fakeDeps());
const call = (path: string) => app(new Request(`https://paite.lamkalabs.com${path}`), env as any);

describe("word share pictures", () => {
  it("serves a 1200 x 630 PNG for a dictionary word", async () => {
    const r = await call("/og/word/tui.png");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/png");
    expect(r.headers.get("cache-control")).toBe("public, max-age=86400");
    const b = new Uint8Array(await r.arrayBuffer());
    expect([...b.slice(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const dv = new DataView(b.buffer);
    expect([dv.getUint32(16), dv.getUint32(20)]).toEqual([1200, 630]);
  });
  it("404s for an unknown slug and for a name that is not .png", async () => {
    expect((await call("/og/word/zzqxjwv-nothing.png")).status).toBe(404);
    expect((await call("/og/word/tui")).status).toBe(404);
  });
  it("escapes < & \" in the text and still renders", async () => {
    const svg = wordSvg({ head: 'a<b & "c"', label: "Paite → English", senses: ["x < y & z", '"quoted"'] });
    expect(svg).not.toContain("<b");
    expect(svg).toContain("a&lt;b &amp; &quot;c&quot;");
    const b = await renderPng(svg);
    expect(b[1]).toBe(0x50);
  });
  it("shrinks a long headword and ends long senses with an ellipsis", () => {
    const svg = wordSvg({ head: "supercalifragilistic expialidocious word", label: "English → Paite", senses: ["lorem ipsum dolor sit amet ".repeat(12)] });
    expect(svg).toContain("…");
    expect(svg).not.toContain('font-size="110"');
  });
  it("the word page points og:image and twitter:image at it", async () => {
    const t = await (await call("/dictionary/tui")).text();
    const u = "https://paite.lamkalabs.com/og/word/tui.png";
    expect(t).toContain(`<meta property="og:image" content="${u}">`);
    expect(t).toContain(`<meta name="twitter:image" content="${u}">`);
    expect(t).toContain('<meta property="og:image:width" content="1200">');
    expect(t).toContain('<meta property="og:image:height" content="630">');
    expect(t).toMatch(/<meta property="og:image:alt" content="Tui: [^"]+">/);
    expect(t).not.toContain("/og.png");
  });
});
