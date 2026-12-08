-- Plan 044 part B: learning groups with a shared monthly goal. Joined with a code; no ranking, no messages.
CREATE TABLE groups (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 2 AND 60),
  code TEXT NOT NULL UNIQUE,
  leader_id INTEGER NOT NULL REFERENCES writers (id),
  monthly_goal INTEGER NOT NULL DEFAULT 100 CHECK (monthly_goal BETWEEN 1 AND 100000),
  created_at INTEGER NOT NULL,
  closed_at INTEGER
);
CREATE TABLE group_members (
  group_id INTEGER NOT NULL REFERENCES groups (id),
  writer_id INTEGER NOT NULL REFERENCES writers (id),
  joined_at INTEGER NOT NULL,
  left_at INTEGER,
  PRIMARY KEY (group_id, writer_id)
);
CREATE INDEX group_members_writer ON group_members (writer_id);
