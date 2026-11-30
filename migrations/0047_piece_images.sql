-- Pictures in long-form writing (plans/editor-v2.md, phase 3). The file is in R2 WIKI_FILES at
-- pieces/<id>.<ext>; this row says who uploaded it. A picture is public only while a published
-- Laikung Pa'n piece uses it; otherwise only its uploader and reviewers can see it (src/images.ts).
CREATE TABLE IF NOT EXISTS piece_images (
  id TEXT PRIMARY KEY,                 -- 20 random lowercase letters and digits
  uploader TEXT NOT NULL,              -- 'w:<writer id>' or 'r:<reviewer email>'
  type TEXT NOT NULL CHECK (type IN ('image/webp', 'image/jpeg')),
  size INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS piece_images_uploader ON piece_images (uploader, created_at);
