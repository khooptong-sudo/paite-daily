-- Books (src/books.ts): a picture of every PDF page, so the reader shows pages at once instead of
-- drawing them from a large PDF; and whether the author lets people download the PDF.
ALTER TABLE books ADD COLUMN pictures INTEGER NOT NULL DEFAULT 0;
ALTER TABLE books ADD COLUMN downloadable INTEGER NOT NULL DEFAULT 0;
-- The owner has the author's permission (2 Dec 2026) for the two books on the shelf.
UPDATE books SET downloadable = 1 WHERE id IN (1, 2);
