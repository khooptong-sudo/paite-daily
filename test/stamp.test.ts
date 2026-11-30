import { describe, expect, it } from "vitest";
import sw from "../public/sw.js?raw";

// Every ?v= tag on the site's own files must match the service worker's cache version, so pages
// always fetch the current build (scripts/stamp.mjs sets them; npm run deploy runs it).
const pages = import.meta.glob(["../public/**/*.html", "!../public/vendor/**"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const shells = import.meta.glob("../src/**/*.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("asset version tags", () => {
  it("all match the cache version in sw.js", () => {
    const version = sw.match(/paite-daily-v(\d+)/)![1];
    const stale: string[] = [];
    let seen = 0;
    for (const [file, text] of Object.entries({ ...pages, ...shells })) {
      for (const m of text.matchAll(/(?:src|href)="\/[^"?#\s]+\?v=(\d+)"/g)) { seen++; if (m[1] !== version) stale.push(`${file}: ${m[0]}`); }
    }
    expect(seen).toBeGreaterThan(0);
    expect(stale, "run npm run stamp").toEqual([]);
  });
});
