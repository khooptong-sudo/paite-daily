-- Laigelhdan (plans/060): the site's agreed writing rules. Public only when approved AND the author's consent is given.
CREATE TABLE IF NOT EXISTS style_rules (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  title_en TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  summary_en TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT '',
  source_date TEXT NOT NULL DEFAULT '',
  consent TEXT NOT NULL DEFAULT 'pending' CHECK (consent IN ('pending','given','refused')),
  consent_note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','withdrawn')),
  notes TEXT NOT NULL DEFAULT '',
  ord INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  reviewed_by TEXT,
  created_at INTEGER NOT NULL,
  reviewed_at INTEGER,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS style_rules_public ON style_rules (status, consent, ord, id);

CREATE TABLE IF NOT EXISTS style_examples (
  id INTEGER PRIMARY KEY,
  rule_id INTEGER NOT NULL REFERENCES style_rules(id) ON DELETE CASCADE,
  "right" TEXT NOT NULL,
  wrong TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  ord INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS style_examples_by_rule ON style_examples (rule_id, ord);

CREATE TABLE IF NOT EXISTS style_rule_edits (
  id INTEGER PRIMARY KEY,
  rule_id INTEGER NOT NULL,
  field TEXT NOT NULL,
  old TEXT NOT NULL,
  edited_by TEXT NOT NULL,
  edited_at INTEGER NOT NULL
);
