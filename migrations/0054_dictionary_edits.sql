-- Fixing the dictionary (src/dictionaryedits.ts). The app's word list is bundled (src/dictionary.json) and
-- never changed; these tables lay corrections over it.
-- dictionary_fixes: a visitor's suggested correction to one entry, waiting for a reviewer.
-- dictionary_edits: a reviewer's version of an entry (all its meanings), or the entry hidden. "entry" is the
-- entry's key: "pck|<folded Paite headword>" or "en|<folded English headword>".
CREATE TABLE IF NOT EXISTS dictionary_fixes (
  id INTEGER PRIMARY KEY,
  entry TEXT NOT NULL,
  head TEXT NOT NULL,
  suggestion TEXT NOT NULL,
  note TEXT,
  name TEXT,
  phone_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'applied', 'dismissed')),
  created_at INTEGER NOT NULL,
  decided_by TEXT,
  decided_at INTEGER
);
CREATE INDEX IF NOT EXISTS dictionary_fixes_open ON dictionary_fixes (status, id);
CREATE INDEX IF NOT EXISTS dictionary_fixes_phone ON dictionary_fixes (phone_id, created_at);

CREATE TABLE IF NOT EXISTS dictionary_edits (
  entry TEXT PRIMARY KEY,
  head TEXT NOT NULL,
  senses TEXT NOT NULL,
  hidden INTEGER NOT NULL DEFAULT 0,
  edited_by TEXT NOT NULL,
  edited_at INTEGER NOT NULL
);
