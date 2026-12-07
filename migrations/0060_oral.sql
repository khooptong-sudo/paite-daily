-- Oral histories (plans/033-recording-kit.md): a long recording of an elder, sent from a phone in
-- segments (each a complete playable file), with the elder's consent choice and time marks.
CREATE TABLE oral_recordings (
  id INTEGER PRIMARY KEY,
  writer_id INTEGER NOT NULL,
  interviewer TEXT NOT NULL,
  speaker_name TEXT,
  show_name INTEGER NOT NULL DEFAULT 0 CHECK (show_name IN (0, 1)),
  clan TEXT,
  village TEXT,
  birth_year TEXT,
  place TEXT,
  language TEXT NOT NULL DEFAULT 'pck',
  recorded_at INTEGER NOT NULL,
  consent_choice TEXT NOT NULL CHECK (consent_choice IN ('open', 'wiki', 'archive')),
  status TEXT NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'pending', 'accepted', 'rejected', 'withdrawn')),
  segments_expected INTEGER,
  duration_ms INTEGER,
  marks TEXT NOT NULL DEFAULT '[]',
  summary TEXT,
  transcript TEXT,
  reviewed_by TEXT,
  reviewed_at INTEGER,
  review_note TEXT,
  wiki_source_id INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX oral_recordings_writer ON oral_recordings (writer_id, status);
CREATE INDEX oral_recordings_status ON oral_recordings (status, consent_choice);
CREATE TABLE oral_segments (
  recording_id INTEGER NOT NULL REFERENCES oral_recordings (id),
  n INTEGER NOT NULL,
  r2_key TEXT NOT NULL UNIQUE,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (recording_id, n)
);
