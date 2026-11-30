-- A book page with no text (a blank sheet, a picture only): recorded as done so the AI does not read it again
-- and the book can count as fully read (src/books.ts).
CREATE TABLE IF NOT EXISTS book_blank_pages (
  book_id INTEGER NOT NULL,
  page INTEGER NOT NULL,
  PRIMARY KEY (book_id, page)
);
