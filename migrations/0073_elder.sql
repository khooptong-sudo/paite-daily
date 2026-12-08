-- Ask an Elder (/elder, plans/048): a learner's question, checked by reviewers, answered by a Paite speaker with a voice note.
CREATE TABLE elder_questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  writer_id INTEGER NOT NULL REFERENCES writers(id),
  text TEXT NOT NULL CHECK (length(text) BETWEEN 5 AND 300),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'open', 'rejected', 'closed')),
  review_note TEXT,
  reviewed_by TEXT,
  reviewed_at INTEGER,
  created_at INTEGER NOT NULL,
  first_answer_at INTEGER,
  email_sent_at INTEGER
);
CREATE INDEX elder_questions_status ON elder_questions (status, id);
CREATE INDEX elder_questions_writer ON elder_questions (writer_id, id);

CREATE TABLE elder_answers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  question_id INTEGER NOT NULL REFERENCES elder_questions(id),
  writer_id INTEGER NOT NULL REFERENCES writers(id),
  r2_key TEXT NOT NULL,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  consent_choice TEXT NOT NULL CHECK (consent_choice IN ('open', 'wiki')),
  show_name INTEGER NOT NULL DEFAULT 1 CHECK (show_name IN (0, 1)),
  draft TEXT,
  transcript TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected', 'withdrawn')),
  review_note TEXT,
  reviewed_by TEXT,
  reviewed_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX elder_answers_question ON elder_answers (question_id, status);
CREATE INDEX elder_answers_status ON elder_answers (status, id);
CREATE INDEX elder_answers_writer ON elder_answers (writer_id, question_id);
