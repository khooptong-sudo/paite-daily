-- Linked entities (plan 035): places, clans and people, each fact with its own source passage. Nothing is deleted: removal sets removed_at.
CREATE TABLE kb_entities (
  id INTEGER PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('place', 'clan', 'person')),
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  alt_names TEXT NOT NULL DEFAULT '[]',
  summary TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending', 'published', 'withdrawn')),
  living INTEGER NOT NULL DEFAULT 0,
  consent_id INTEGER,                   -- consents.id in the main database, for a living person
  created_by TEXT NOT NULL,
  published_by TEXT,
  published_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX kb_entities_slug ON kb_entities (type, slug);
CREATE TABLE kb_statements (
  id INTEGER PRIMARY KEY,
  entity_id INTEGER NOT NULL,
  prop TEXT NOT NULL,
  value_text TEXT,
  value_entity_id INTEGER,
  value_year INTEGER,
  value_year_end INTEGER,
  lat REAL,
  lng REAL,
  chunk_id INTEGER NOT NULL,
  source_id INTEGER NOT NULL,
  note TEXT,
  added_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  removed_at INTEGER,
  removed_by TEXT,
  removed_reason TEXT
);
CREATE INDEX kb_statements_entity ON kb_statements (entity_id);
