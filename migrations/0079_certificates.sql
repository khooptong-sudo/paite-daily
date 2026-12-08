-- Plan 054: certificates. A person who has given to Paite can issue a certificate for a milestone; each has a
-- short code and a public check page (/verify/<code>). Numbers and the name are frozen at issue time, so the
-- check page reads one row by the unique code and never recounts.
CREATE TABLE certificates (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  writer_id INTEGER NOT NULL REFERENCES writers (id),
  kind TEXT NOT NULL CHECK (kind IN ('contributor', 'voice', 'reviewer')),
  milestone INTEGER NOT NULL,
  count INTEGER NOT NULL,
  name TEXT NOT NULL,
  issued_at INTEGER NOT NULL,
  revoked_at INTEGER,
  revoked_by TEXT,
  revoked_note TEXT,
  UNIQUE (writer_id, kind, milestone)
);
CREATE INDEX certificates_by_writer ON certificates (writer_id);
