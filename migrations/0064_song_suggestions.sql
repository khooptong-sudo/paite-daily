-- Plan 042: anyone can suggest English for a song line; reviewers choose which one is shown.
CREATE TABLE song_suggestions (
  id INTEGER PRIMARY KEY,
  song_id INTEGER NOT NULL REFERENCES songs (id),
  line_id INTEGER NOT NULL REFERENCES song_lines (id),
  english TEXT NOT NULL,                      -- max 300
  phone_id TEXT,                              -- contributor session
  writer_id INTEGER,                          -- writers.id, when sent from /write/songs
  contributor_name TEXT,                      -- max 60, optional
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'used', 'not_used')),
  created_at INTEGER NOT NULL,
  reviewed_by TEXT,
  reviewed_at INTEGER
);
CREATE INDEX song_suggestions_line ON song_suggestions (line_id, status);
CREATE INDEX song_suggestions_song ON song_suggestions (song_id, status);
CREATE INDEX song_suggestions_phone ON song_suggestions (phone_id);
ALTER TABLE song_lines ADD COLUMN translator_name TEXT;  -- credit for a public suggester ('' = no name)
