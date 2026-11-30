// Dry run of the wiki/ and books/ dataset export against the live databases (read-only SELECTs).
// Builds the files with the same renderCollections the Worker uses, writes them to an output folder
// for review, and prints each path with its count. Nothing goes to GitHub.
//   node scripts/collections-dry-run.mjs [out-dir]      (needs wrangler logged in; Node 23.6+ for .ts imports)
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { renderCollections } from "../src/collections.ts";

const out = process.argv[2] ?? "collections-dry-run";
const q = (db, sql) => {
  const raw = execFileSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "d1", "execute", db, "--remote", "--json", "--command", sql], { encoding: "utf8", env: { ...process.env, CI: "1" }, maxBuffer: 1 << 28 });
  return JSON.parse(raw.slice(raw.indexOf("[")))[0].results;
};

const books = q("paite-daily", "SELECT id, slug, title, author, year, language, kb_source_id, pages, scanned, readable, status FROM books ORDER BY id");
const sources = q("paite-wiki", "SELECT id, kind, title, author, publisher, year, url, language, rights, rights_note FROM kb_sources WHERE status = 'approved' AND exportable = 1 AND kind <> 'site' ORDER BY id");
const chunks = sources.length
  ? q("paite-wiki", `SELECT source_id, ordinal, locator, text FROM kb_chunks WHERE source_id IN (${sources.map((s) => s.id).join(",")}) ORDER BY source_id, ordinal`)
  : [];

for (const f of renderCollections({ sources, chunks, books })) {
  const p = join(out, f.path);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, f.content);
  console.log(`${f.path.padEnd(22)} ${String(f.items).padStart(6)} items  ${Buffer.byteLength(f.content)} bytes`);
}
