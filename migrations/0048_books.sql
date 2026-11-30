-- Books (plans/books.md): a PDF the author shared, stored in R2 WIKI_FILES at books/<id>.pdf, read on
-- the site with pdf.js and fed to the wiki through its own source (kb_source_id, in the paite-wiki DB).
CREATE TABLE IF NOT EXISTS books (
  id INTEGER PRIMARY KEY,
  slug TEXT UNIQUE,                         -- '<title-slug>-<id>'
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  author TEXT NOT NULL CHECK (length(author) BETWEEN 1 AND 120),
  year TEXT,
  language TEXT NOT NULL CHECK (language IN ('pck', 'en', 'mixed')),
  kb_source_id INTEGER,                     -- the wiki source holding its text (pending until a second reviewer approves)
  r2_key TEXT NOT NULL,
  upload_id TEXT,                           -- R2 multipart upload while status = 'uploading'
  size INTEGER NOT NULL,
  pages INTEGER NOT NULL CHECK (pages BETWEEN 1 AND 5000),
  page_w REAL NOT NULL,
  page_h REAL NOT NULL,
  spreads INTEGER NOT NULL DEFAULT 0,       -- 1: each PDF page holds two printed pages side by side
  scanned INTEGER NOT NULL DEFAULT 0,       -- 1: pictures only; the text comes from the AI reading the pages
  readable INTEGER NOT NULL DEFAULT 0,      -- 1: anyone may read it online (the author agreed)
  cover_key TEXT,                           -- R2 books/<id>-cover.webp, drawn from the first page at upload
  status TEXT NOT NULL CHECK (status IN ('uploading', 'ready')),
  added_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
