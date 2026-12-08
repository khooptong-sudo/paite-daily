-- Graded readers (/read, plans/047): the level of each public Paite text, worked out in the nightly job.
-- sub is the kind shown on the card (poem, story, article, note, book, oral).
CREATE TABLE reader_levels (
  kind TEXT NOT NULL,
  ref_id INTEGER NOT NULL,
  level INTEGER NOT NULL,
  words INTEGER NOT NULL,
  sentences INTEGER NOT NULL,
  rare REAL NOT NULL,
  title TEXT NOT NULL,
  sub TEXT NOT NULL,
  author TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (kind, ref_id)
);
CREATE INDEX reader_levels_level ON reader_levels (level, sub);
