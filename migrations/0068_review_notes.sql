-- My reviews (/review/mine): a reviewer's own notes on anything they reviewed, and a history of edits
-- made there. `kind` names the lane and `ref_id` the row in that lane's table:
--   sentence -> reviews.id, saying -> proverb_reviews.id, word -> word_submissions.id, link -> word_links.id,
--   recording -> recordings.id, wordrec -> word_recordings.id, oral -> oral_recordings.id,
--   wiki -> kb_sources.id (WIKI database), writing -> writings.id, song -> song_lines.id, dictfix -> dictionary_fixes.id
CREATE TABLE review_notes (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  ref_id INTEGER NOT NULL,
  reviewer_email TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX review_notes_by_ref ON review_notes (kind, ref_id);

-- The values a review had before each edit on /review/mine, so an edit never loses what was there.
CREATE TABLE review_edits (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  ref_id INTEGER NOT NULL,
  editor_email TEXT NOT NULL,
  old_final_paite TEXT,
  old_register TEXT,
  old_note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX review_edits_by_ref ON review_edits (kind, ref_id);

CREATE INDEX IF NOT EXISTS reviews_by_reviewer ON reviews (reviewer_email COLLATE NOCASE, id);
