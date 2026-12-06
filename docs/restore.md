# Restoring from the off-site backup

Every night a second copy of the data goes to a Backblaze B2 bucket, so it survives losing the Cloudflare account. (D1 itself can only roll back 30 days.)

## What is where

| B2 path | What it is |
|---|---|
| `db/YYYY-MM-DD.json.gz` | Dump of the main database (`paite-daily`). Every dump of the last 30 days, plus the one dated the 1st of each month, kept forever. |
| `wiki/YYYY-MM-DD.json.gz` | The same for the wiki database. |
| `files/audio/<key>` | Copy of every file in the audio R2 bucket (`paite-daily-audio`), except its own `backups/`. |
| `files/wiki/<key>` | Copy of every file in the wiki R2 bucket (`paite-wiki-raw`): book PDFs, page images, avatars, originals. |

Files deleted from R2 stay in B2 on purpose.

## Downloading

- Backblaze web UI: Buckets, then Browse Files, then download.
- Command line: `aws s3 cp s3://<bucket>/db/2026-12-07.json.gz . --endpoint-url <B2_ENDPOINT>` with the B2 key id and application key as `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`. The `b2` tool works too. To fetch all files: `aws s3 sync s3://<bucket>/files/audio ./audio --endpoint-url <B2_ENDPOINT>`.

## What a dump looks like

Gunzip it to get JSON: `{ "createdAt": "<ISO time>", "tables": { "<table name>": [ {column: value, ...}, ... ] } }`. One entry per table, one object per row. `d1_migrations` is left out. The wiki dump also skips the `kb_chunks_fts*` tables; after loading, rebuild them with:

    INSERT INTO kb_chunks_fts(kb_chunks_fts) VALUES('rebuild');

## Loading a dump into a fresh D1 database

1. Create the database and apply the migrations (`migrations/` for the main one, `migrations-wiki/` for the wiki) so the tables exist.
2. Turn the dump into SQL, for example `dump2sql.mjs`:

```js
import { gunzipSync } from "node:zlib";
import { readFileSync, writeFileSync } from "node:fs";
const { tables } = JSON.parse(gunzipSync(readFileSync(process.argv[2])));
const lit = (v) => v === null ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replaceAll("'", "''")}'`;
const out = [];
for (const [t, rows] of Object.entries(tables))
  for (const r of rows) {
    const cols = Object.keys(r);
    out.push(`INSERT INTO "${t}" (${cols.map((c) => `"${c}"`).join(",")}) VALUES (${cols.map((c) => lit(r[c])).join(",")});`);
  }
writeFileSync(process.argv[3], out.join("\n"));
```

3. Load it: `npx wrangler d1 execute <db> --remote --file dump.sql`. Large files may need splitting into several smaller ones.
4. Upload the files back to R2 from the `files/` copies.
