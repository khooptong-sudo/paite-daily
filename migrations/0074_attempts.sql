-- Mistakes welcome (/try, plans/050): a learner's own Paite attempt at an English sentence, corrected by a reviewer.
-- A corrected or right attempt also makes a verified pair in sentences (source 'attempt'), answers and reviews.
CREATE TABLE learner_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  writer_id INTEGER NOT NULL REFERENCES writers(id),
  english TEXT NOT NULL CHECK (length(english) BETWEEN 2 AND 300),
  attempt TEXT NOT NULL CHECK (length(attempt) BETWEEN 2 AND 300),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'corrected', 'correct', 'not_taken', 'withdrawn')),
  corrected TEXT,
  english_final TEXT,
  note TEXT CHECK (note IS NULL OR length(note) <= 500),
  reviewed_by TEXT,
  reviewed_at INTEGER,
  sentence_id INTEGER,
  review_id INTEGER,
  email_me INTEGER NOT NULL DEFAULT 0 CHECK (email_me IN (0, 1)),
  emailed_at INTEGER,
  seen_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX learner_attempts_status ON learner_attempts (status, created_at);
CREATE INDEX learner_attempts_writer ON learner_attempts (writer_id, created_at);
