-- Plan 053: events (/events). Dated community pushes with one landing page each. The table is called
-- campaigns because `events` is already the visitor-analytics table (0015). Counts are stored and refreshed
-- by the */15 cron for running or just-ended events; no page view counts anything.
CREATE TABLE campaigns (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('sentences', 'writing', 'words')),
  intro TEXT NOT NULL DEFAULT '' CHECK (length(intro) <= 600),
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL,
  goal INTEGER NOT NULL DEFAULT 100,
  say_pack TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX campaigns_by_time ON campaigns (status, ends_at);
CREATE TABLE campaign_counts (
  campaign_id INTEGER PRIMARY KEY REFERENCES campaigns (id),
  total INTEGER NOT NULL DEFAULT 0,
  pack_done INTEGER,
  updated_at INTEGER NOT NULL
);
CREATE TABLE campaign_group_counts (
  campaign_id INTEGER NOT NULL REFERENCES campaigns (id),
  group_id INTEGER NOT NULL REFERENCES groups (id),
  total INTEGER NOT NULL,
  PRIMARY KEY (campaign_id, group_id)
);
ALTER TABLE writings ADD COLUMN campaign_id INTEGER REFERENCES campaigns (id);
CREATE INDEX writings_by_campaign ON writings (campaign_id, status, published_at);
CREATE TABLE campaign_highlights (
  campaign_id INTEGER NOT NULL REFERENCES campaigns (id),
  writing_id INTEGER NOT NULL REFERENCES writings (id),
  by TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (campaign_id, writing_id)
);
-- Indexes so every count is a range read (D1 bills rows read).
CREATE INDEX IF NOT EXISTS reviews_by_time ON reviews (created_at, decision, undone_at);
CREATE INDEX IF NOT EXISTS word_submissions_by_status_time ON word_submissions (status, decided_at);
CREATE INDEX IF NOT EXISTS nw_proposals_by_status_time ON nw_proposals (status, reviewed_at);
CREATE INDEX IF NOT EXISTS nw_proposals_by_writer ON nw_proposals (writer_id, status, reviewed_at);
-- Times are ms (UTC). Both seeds run in India Standard Time.
INSERT INTO campaigns (slug, title, kind, intro, starts_at, ends_at, goal, say_pack, status, created_at, updated_at) VALUES
  ('christmas-words-week', 'Christmas words week', 'sentences', 'Help Paite say Christmas. Translate Christmas sentences, record them, and teach the words to your family. Every sentence is checked by a Paite speaker.', 1797532200000, 1798223399999, 200, 'christmas', 'published', CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  ('paite-story-contest', 'Paite story contest', 'writing', 'Write a short story in Paite: from your village, your family, or your imagination. Send it on Laikung Pa''n and choose this contest. Editors read every story; some will be highlighted.', 1798741800000, 1801420199999, 50, NULL, 'published', CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000);
