-- AI-led chat (/api/converse). Every reply the assistant gives is kept for 30 days so a visitor can
-- correct a Paite line in place; the part index in a correction points into parts_json. visitor_key is the
-- same hashed-IP key /api/ask uses, never the address itself. Rows older than 30 days are deleted on insert.
CREATE TABLE chat_replies (
  id INTEGER PRIMARY KEY,
  visitor_key TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('line', 'ask', 'chat')),
  q TEXT NOT NULL,
  parts_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX chat_replies_age ON chat_replies (created_at);

-- A visitor's correction of a Paite line the AI wrote. It also becomes a sentences row (source 'chat') and an
-- answers row, so it goes through the normal reviewers; this table keeps every correction even when the
-- sentence was already verified or full (status 'queued_elsewhere', sentence_id says which one).
CREATE TABLE chat_corrections (
  id INTEGER PRIMARY KEY,
  reply_id INTEGER NOT NULL REFERENCES chat_replies (id),
  part_index INTEGER NOT NULL,
  ai_paite TEXT NOT NULL,
  paite TEXT NOT NULL,
  en TEXT NOT NULL,
  note TEXT,
  visitor_key TEXT NOT NULL,
  sentence_id INTEGER REFERENCES sentences (id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  status TEXT NOT NULL CHECK (status IN ('queued', 'queued_elsewhere'))
);
CREATE INDEX chat_corrections_by_sentence ON chat_corrections (sentence_id);

-- The daily question limit, the site-wide daily cap and the hourly correction limit are counters in the wiki
-- database's kb_counters (the same ones /api/ask uses), so no counter table is added here.
