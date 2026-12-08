-- Paite words for new things (/new-words, plans/051): people propose Paite words for modern things, others vote,
-- a reviewer recommends one and it joins the dictionary (glossary). Everything people write is checked first.
CREATE TABLE nw_things (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  english TEXT NOT NULL CHECK (length(english) BETWEEN 2 AND 60),
  note TEXT CHECK (note IS NULL OR length(note) <= 120),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'open', 'rejected', 'closed')),
  writer_id INTEGER REFERENCES writers(id),
  review_note TEXT CHECK (review_note IS NULL OR length(review_note) <= 500),
  reviewed_by TEXT,
  reviewed_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX nw_things_english ON nw_things (lower(english));
CREATE INDEX nw_things_status ON nw_things (status, created_at);

CREATE TABLE nw_proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  thing_id INTEGER NOT NULL REFERENCES nw_things(id),
  writer_id INTEGER NOT NULL REFERENCES writers(id),
  paite TEXT NOT NULL CHECK (length(paite) BETWEEN 1 AND 60),
  why TEXT CHECK (why IS NULL OR length(why) <= 300),
  show_name INTEGER NOT NULL DEFAULT 0 CHECK (show_name IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'open', 'rejected', 'recommended', 'withdrawn')),
  review_note TEXT CHECK (review_note IS NULL OR length(review_note) <= 500),
  reviewed_by TEXT,
  reviewed_at INTEGER,
  glossary_id INTEGER,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX nw_proposals_paite ON nw_proposals (thing_id, lower(paite)) WHERE status IN ('pending', 'open', 'recommended');
CREATE UNIQUE INDEX nw_proposals_writer ON nw_proposals (thing_id, writer_id) WHERE status IN ('pending', 'open', 'recommended');
CREATE INDEX nw_proposals_status ON nw_proposals (status, created_at);

CREATE TABLE nw_votes (
  thing_id INTEGER NOT NULL REFERENCES nw_things(id),
  proposal_id INTEGER NOT NULL REFERENCES nw_proposals(id),
  writer_id INTEGER NOT NULL REFERENCES writers(id),
  at INTEGER NOT NULL,
  PRIMARY KEY (thing_id, writer_id)
);
CREATE INDEX nw_votes_proposal ON nw_votes (proposal_id);

INSERT INTO nw_things (english, status, created_at)
  SELECT value, 'open', CAST(strftime('%s', 'now') AS INTEGER) * 1000 FROM json_each('["Phone","Mobile phone","Charger","Battery","Internet","Wi-Fi","Website","App","Email","Password","Selfie","Screenshot","Video call","Laptop","Earphones","Download","Upload","Online","Emoji","Microwave"]');
