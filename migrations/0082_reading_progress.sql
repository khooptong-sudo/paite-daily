-- Reading progress on the account (plans/057): which /read texts a signed-in person finished, and the best word-quiz score.
-- Private to the person; nothing here is counted or shown to anyone else.
CREATE TABLE reading_progress (
  writer_id INTEGER NOT NULL REFERENCES writers (id),
  kind TEXT NOT NULL,
  ref_id INTEGER NOT NULL,
  finished_at INTEGER NOT NULL,
  best_score INTEGER,
  PRIMARY KEY (writer_id, kind, ref_id)
);
