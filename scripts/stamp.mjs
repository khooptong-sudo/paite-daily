// Sets every ?v= tag on the site's own scripts and stylesheets to the service worker's cache version
// (const CACHE = "paite-daily-vN" in public/sw.js), so a deploy that bumps the cache also makes every
// page fetch fresh copies of those files. `npm run deploy` runs it; test/stamp.test.ts fails if a tag
// is left behind. `node scripts/stamp.mjs --check` only reports.
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const version = readFileSync(join(root, "public/sw.js"), "utf8").match(/paite-daily-v(\d+)/)?.[1];
if (!version) { console.error("stamp: no paite-daily-vN in public/sw.js"); process.exit(1); }

// A local file reference with a version tag: src="/x.js?v=12" or href="/x.css?v=12".
const TAG = /((?:src|href)="\/[^"?#\s]+)\?v=(\d+)"/g;

function walk(dir, ext, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (name === "vendor" || name === "node_modules") continue;
    if (statSync(p).isDirectory()) walk(p, ext, out);
    else if (ext.some((e) => name.endsWith(e))) out.push(p);
  }
  return out;
}

const check = process.argv.includes("--check");
const files = [...walk(join(root, "public"), [".html"]), ...walk(join(root, "src"), [".ts"])];
let changed = 0, stale = 0;
for (const f of files) {
  const s = readFileSync(f, "utf8");
  let n = 0;
  const t = s.replace(TAG, (m, ref, v) => { if (v === version) return m; n++; return `${ref}?v=${version}"`; });
  if (!n) continue;
  stale += n;
  if (check) console.log(`stale: ${relative(root, f)} (${n})`);
  else { writeFileSync(f, t); changed++; console.log(`stamped v${version}: ${relative(root, f)} (${n})`); }
}
if (check && stale) { console.error(`stamp: ${stale} tag(s) are not v${version}; run npm run stamp`); process.exit(1); }
if (!check) console.log(changed ? `stamp: ${changed} file(s) set to v${version}` : `stamp: all tags already v${version}`);
