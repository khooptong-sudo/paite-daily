-- Same & Opposite after approval: reviewers can correct or remove a checked pair, and check the groups
-- of words the list gives the same English meaning (confirm them as pairs, or set a group aside).
-- link_log keeps every change with the words as they were, so a mistake can be traced and undone.
CREATE TABLE IF NOT EXISTS link_log (
  id INTEGER PRIMARY KEY,
  link_id INTEGER,                          -- word_links.id (null for a group set aside)
  reviewer_email TEXT NOT NULL,
  reviewer_name TEXT,
  action TEXT NOT NULL CHECK (action IN ('edit', 'remove', 'confirm', 'dismiss')),
  old_paite TEXT,
  old_other TEXT,
  old_kind TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS link_log_by_link ON link_log (link_id, id);
-- A shared-meaning group a reviewer set aside ("not the same"): hidden from review and from the public list.
CREATE TABLE IF NOT EXISTS shared_dismissed (
  english_key TEXT PRIMARY KEY,             -- the English meaning, trimmed and lower-cased
  dismissed_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
