-- Half-finished "Add a Source" forms, saved on the server so a reviewer can carry on later from any device.
-- owner: the reviewer's email. Drafts are private to their owner and the wiki never reads them.
-- fields: JSON of the form (kind, rights, title, author, publisher, year, url, language, rightsNote, text). Nothing is required; a draft may be incomplete.
-- A draft is deleted when its source is added, or by its owner.
CREATE TABLE kb_source_drafts (
  id INTEGER PRIMARY KEY,
  owner TEXT NOT NULL,
  fields TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX kb_source_drafts_owner ON kb_source_drafts (owner, updated_at);
