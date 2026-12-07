-- Plan 035 Build B: which articles link to which names (updated when an article is published),
-- and edits to a published entity's name, other names and summary (held until a different reviewer approves).
CREATE TABLE kb_links (
  article_id INTEGER NOT NULL,
  type TEXT,                            -- place | clan | person, or NULL for a bare [[name]]
  name TEXT NOT NULL                    -- lower-case, as written
);
CREATE INDEX kb_links_article ON kb_links (article_id);
ALTER TABLE kb_entities ADD COLUMN pending_name TEXT;
ALTER TABLE kb_entities ADD COLUMN pending_alt_names TEXT;
ALTER TABLE kb_entities ADD COLUMN pending_summary TEXT;
ALTER TABLE kb_entities ADD COLUMN pending_by TEXT;
ALTER TABLE kb_entities ADD COLUMN pending_at INTEGER;
CREATE TABLE kb_entity_history (
  id INTEGER PRIMARY KEY,
  entity_id INTEGER NOT NULL,
  name TEXT NOT NULL,                   -- the values before the change
  alt_names TEXT NOT NULL,
  summary TEXT,
  changed_by TEXT NOT NULL,
  approved_by TEXT,
  at INTEGER NOT NULL
);
CREATE INDEX kb_entity_history_entity ON kb_entity_history (entity_id);
