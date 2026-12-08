-- "How do I say this?" (/say): a learner's question in English. When reviewers accept a translation of the same
-- phrase, the question is marked answered and, if the person asked, they are told by email.
-- chat_wants.vetted already exists (0033).
CREATE TABLE say_requests (
  id INTEGER PRIMARY KEY,
  english_key TEXT NOT NULL,
  english TEXT NOT NULL,
  phone_id TEXT NOT NULL,
  writer_id INTEGER,
  email_me INTEGER NOT NULL DEFAULT 0,
  ip_hash TEXT,
  created_at INTEGER NOT NULL,
  answered_at INTEGER,
  sentence_id INTEGER,
  seen_at INTEGER
);
CREATE INDEX say_requests_key ON say_requests (english_key, answered_at);
CREATE INDEX say_requests_phone ON say_requests (phone_id, created_at);
CREATE INDEX say_requests_writer ON say_requests (writer_id);
CREATE UNIQUE INDEX say_requests_open ON say_requests (phone_id, english_key) WHERE answered_at IS NULL;
