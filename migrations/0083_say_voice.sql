-- "How do I say this?" voice questions (plan 058). Private: only reviewers hear the audio, which is deleted once the
-- question is written down or turned down (or after 30 days). Never exported.
CREATE TABLE say_voice (
  id INTEGER PRIMARY KEY,
  phone_id TEXT NOT NULL,
  writer_id INTEGER,
  email_me INTEGER NOT NULL DEFAULT 0,
  ip_hash TEXT,
  r2_key TEXT UNIQUE,
  mime TEXT,
  bytes INTEGER,
  duration_ms INTEGER,
  created_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','written','declined','expired')),
  english TEXT,
  request_id INTEGER,
  reviewed_by TEXT,
  reviewed_at INTEGER,
  seen_at INTEGER
);
CREATE INDEX say_voice_status ON say_voice (status, created_at);
CREATE INDEX say_voice_phone ON say_voice (phone_id, created_at);
CREATE INDEX say_voice_writer ON say_voice (writer_id) WHERE writer_id IS NOT NULL;
CREATE INDEX say_voice_ip ON say_voice (ip_hash, created_at);
CREATE INDEX say_requests_ip ON say_requests (ip_hash, created_at);
