-- Plan 059 part B: comments and pictures on new-word things (plan 051). Everything is reviewed before it is public.
CREATE TABLE nw_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  thing_id INTEGER NOT NULL REFERENCES nw_things (id),
  writer_id INTEGER NOT NULL REFERENCES writers (id),
  body TEXT NOT NULL CHECK (length(body) BETWEEN 2 AND 500),
  show_name INTEGER NOT NULL DEFAULT 0 CHECK (show_name IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'open', 'rejected', 'withdrawn')),
  review_note TEXT,
  reviewed_by TEXT,
  reviewed_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX nw_comments_thing ON nw_comments (thing_id, status, id);
CREATE INDEX nw_comments_status ON nw_comments (status, created_at);
CREATE INDEX nw_comments_writer ON nw_comments (writer_id, created_at);
CREATE TABLE nw_pictures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  thing_id INTEGER NOT NULL REFERENCES nw_things (id),
  writer_id INTEGER NOT NULL REFERENCES writers (id),
  r2_key TEXT NOT NULL UNIQUE,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  rights INTEGER NOT NULL CHECK (rights = 1),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'open', 'rejected', 'withdrawn')),
  review_note TEXT,
  reviewed_by TEXT,
  reviewed_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX nw_pictures_thing ON nw_pictures (thing_id, status, id);
CREATE INDEX nw_pictures_status ON nw_pictures (status, created_at);
CREATE INDEX nw_pictures_writer ON nw_pictures (writer_id, created_at);
