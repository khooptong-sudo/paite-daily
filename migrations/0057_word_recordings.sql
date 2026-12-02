-- Say this word: a visitor records a single dictionary word (not a sentence). Same shape as recordings:
-- the clip lives in R2 under r2_key, one reviewer's accept publishes it at /audio/w/<id>.
CREATE TABLE word_recordings (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL,
  word TEXT NOT NULL,
  phone_id TEXT NOT NULL,
  contributor_name TEXT,
  r2_key TEXT NOT NULL UNIQUE,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  consent TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected')),
  reviewed_by TEXT,
  reviewed_at TEXT,
  review_note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX word_recordings_by_slug ON word_recordings (slug, status);
CREATE INDEX word_recordings_queue ON word_recordings (status, id);
