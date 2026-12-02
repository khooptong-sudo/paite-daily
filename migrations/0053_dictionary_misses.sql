-- Dictionary searches that found no word (src/dictionary.ts recordMiss): the folded query, how it was typed
-- last, how often, and whether a reviewer has dealt with it. Reviewers see the most searched first (/review).
CREATE TABLE IF NOT EXISTS dictionary_misses (
  q TEXT PRIMARY KEY,
  shown TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 1,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  done INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS dictionary_misses_open ON dictionary_misses (done, count DESC);
