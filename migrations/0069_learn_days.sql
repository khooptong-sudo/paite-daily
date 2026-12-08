-- Plan 044: lesson days kept per account so a streak follows the person to every phone.
-- One finished lesson a day counts. day is YYYY-MM-DD (UTC).
CREATE TABLE learn_days (
  writer_id INTEGER NOT NULL REFERENCES writers (id),
  day TEXT NOT NULL,
  level INTEGER NOT NULL,
  score INTEGER,
  PRIMARY KEY (writer_id, day)
);
CREATE TABLE learn_prefs (
  writer_id INTEGER PRIMARY KEY REFERENCES writers (id),
  pick INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER
);
