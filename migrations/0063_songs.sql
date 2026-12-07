-- La Lehkhiak (plans/041-la-lehkhiak.md): songs with Paite lyrics, translated line by line into English.
CREATE TABLE songs (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  title_en TEXT,
  lyricist TEXT,
  composer TEXT,
  singer TEXT,
  year INTEGER,
  source TEXT,
  link TEXT,                                  -- http(s) only
  rights_holder TEXT NOT NULL,
  rights_evidence TEXT NOT NULL,              -- how permission was given
  open_data INTEGER NOT NULL DEFAULT 0 CHECK (open_data IN (0, 1)),
  consent_id INTEGER,                         -- consents row
  status TEXT NOT NULL DEFAULT 'translating' CHECK (status IN ('translating', 'published', 'withdrawn')),
  added_by TEXT NOT NULL,                     -- reviewer email
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  published_at INTEGER
);
CREATE INDEX songs_status ON songs (status);

CREATE TABLE song_lines (
  id INTEGER PRIMARY KEY,
  song_id INTEGER NOT NULL REFERENCES songs (id),
  part TEXT NOT NULL,
  n INTEGER NOT NULL,
  paite TEXT NOT NULL,
  english TEXT,
  translator_id INTEGER,                      -- writers.id
  translated_at INTEGER,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'translated', 'approved')),
  reviewed_by TEXT,
  reviewed_at INTEGER,
  review_note TEXT,
  UNIQUE (song_id, n)
);
CREATE INDEX song_lines_song ON song_lines (song_id);
CREATE INDEX song_lines_status ON song_lines (status);
