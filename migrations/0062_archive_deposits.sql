-- plans/037-archive-deposits.md: copies of the open data and oral audio in outside archives.
-- archive_deposits: one row per request or deposit (Software Heritage save requests, Internet Archive items, language-archive items).
CREATE TABLE archive_deposits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  archive TEXT NOT NULL CHECK (archive IN ('ia', 'swh', 'paradisec', 'elar')),
  item TEXT,
  ref TEXT,
  status TEXT,
  detail TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX archive_deposits_item ON archive_deposits (archive, item, id);
-- oral_deposits: which oral recordings the owner has put in a language archive; a withdrawal afterwards sets takedown_needed_at
-- until the owner has told the archive and presses Done (takedown_done_at).
CREATE TABLE oral_deposits (
  recording_id INTEGER NOT NULL,
  archive TEXT NOT NULL,
  deposited_at INTEGER NOT NULL,
  archive_item TEXT,
  takedown_needed_at INTEGER,
  takedown_done_at INTEGER,
  PRIMARY KEY (recording_id, archive)
);
