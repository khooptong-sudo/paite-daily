-- Plan 052: group boards. What a group gave to Paite together (counts for the whole group only), and an
-- optional public wall (/groups). Counts are stored and refreshed (cron, and on demand at most every 10 minutes).
-- The indexes keep every count an index range read: answers, recordings, word_recordings and word_submissions
-- were only indexed by phone, so a count by writer would scan the table (D1 bills rows read).
CREATE INDEX IF NOT EXISTS answers_by_writer_time ON answers (writer_id, created_at);
CREATE INDEX IF NOT EXISTS recordings_by_writer ON recordings (writer_id, status, reviewed_at);
CREATE INDEX IF NOT EXISTS word_recordings_by_writer ON word_recordings (writer_id, status, reviewed_at);
CREATE INDEX IF NOT EXISTS word_submissions_by_writer ON word_submissions (writer_id, status, decided_at);
ALTER TABLE groups ADD COLUMN public INTEGER NOT NULL DEFAULT 0 CHECK (public IN (0, 1));
ALTER TABLE groups ADD COLUMN blurb TEXT CHECK (blurb IS NULL OR length(blurb) <= 80);
ALTER TABLE groups ADD COLUMN wall_hidden INTEGER NOT NULL DEFAULT 0 CHECK (wall_hidden IN (0, 1));
CREATE TABLE group_counts (
  group_id INTEGER PRIMARY KEY REFERENCES groups (id),
  sentences_month INTEGER NOT NULL DEFAULT 0,
  sentences_all INTEGER NOT NULL DEFAULT 0,
  recordings_month INTEGER NOT NULL DEFAULT 0,
  recordings_all INTEGER NOT NULL DEFAULT 0,
  words_month INTEGER NOT NULL DEFAULT 0,
  words_all INTEGER NOT NULL DEFAULT 0,
  month TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
