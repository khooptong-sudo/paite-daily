-- Commenting now needs a signed-in Laikung Pa'n account with a confirmed email (anyone can fake a
-- WhatsApp number, an account with a confirmed email is harder to fake). So a comment points at its
-- writer account (writer_id) and the WhatsApp number is no longer collected.
--
-- Old comments keep their encrypted number (reviewers can still read it), so phone_cipher and phone_iv
-- become NULL-able and writer_id is NULL for those old rows. New rows have writer_id and no number.
-- `name` is the account's name when the comment was written; it stays as written even if the name changes later.
--
-- SQLite cannot drop a NOT NULL, so the table is rebuilt: create the new table, copy every row (ids kept),
-- drop the old one, rename, and recreate the index.
CREATE TABLE writing_comments_new (
  id INTEGER PRIMARY KEY,
  writing_id INTEGER NOT NULL REFERENCES writings (id),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 2 AND 60),
  phone_cipher TEXT,                              -- old rows only (AES-GCM, info 'writing_comments.phone')
  phone_iv TEXT,
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 1000),
  created_at INTEGER NOT NULL,
  deleted_at INTEGER,
  deleted_by TEXT,
  writer_id INTEGER NULL REFERENCES writers (id)  -- the commenter's account; NULL for old rows
);
INSERT INTO writing_comments_new (id, writing_id, name, phone_cipher, phone_iv, body, created_at, deleted_at, deleted_by)
  SELECT id, writing_id, name, phone_cipher, phone_iv, body, created_at, deleted_at, deleted_by FROM writing_comments;
DROP TABLE writing_comments;
ALTER TABLE writing_comments_new RENAME TO writing_comments;
CREATE INDEX writing_comments_by_piece ON writing_comments (writing_id, created_at);

-- A reader can report a comment. One report per account per comment (the primary key makes it idempotent).
-- The first report of a comment emails the owners; reviewers see the count and the newest reported comments first.
CREATE TABLE writing_comment_reports (
  comment_id INTEGER NOT NULL REFERENCES writing_comments (id),
  writer_id INTEGER NOT NULL REFERENCES writers (id),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (comment_id, writer_id)
);
