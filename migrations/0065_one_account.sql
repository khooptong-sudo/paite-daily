-- Plan 043: one account. Rebuild writers so email may be NULL (UNIQUE still holds for non-null values), add a
-- deleted_at mark for account deletion, the provider identities table, and writer_id on what people send.
-- The rebuild copies the rows to a plain table first, drops writers while foreign keys are deferred, recreates it
-- and puts the rows back with the same ids, so every table that points at writers stays valid.
PRAGMA defer_foreign_keys = ON;
CREATE TABLE writers_backup AS SELECT id, email, name, slug, bio, email_verified_at, created_at, blocked_at, avatar_key, honorific FROM writers;
DROP TABLE writers;
CREATE TABLE writers (
  id INTEGER PRIMARY KEY,
  email TEXT UNIQUE,                   -- lower-case; NULL for an account with no email (or a deleted one)
  name TEXT NOT NULL CHECK (length(name) BETWEEN 2 AND 60),
  slug TEXT NOT NULL UNIQUE,
  bio TEXT CHECK (bio IS NULL OR length(bio) <= 300),
  email_verified_at INTEGER,
  created_at INTEGER NOT NULL,
  blocked_at INTEGER,
  avatar_key TEXT,
  honorific TEXT NULL CHECK (honorific IN ('Pu','Pi')),
  deleted_at INTEGER                   -- the person deleted their account (plan 043 section 7); the row stays so credits keep their id
);
INSERT INTO writers (id, email, name, slug, bio, email_verified_at, created_at, blocked_at, avatar_key, honorific) SELECT id, email, name, slug, bio, email_verified_at, created_at, blocked_at, avatar_key, honorific FROM writers_backup;
DROP TABLE writers_backup;

-- A way to sign in with another service. subject is the provider's own stable id for the person.
CREATE TABLE account_identities (
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  writer_id INTEGER NOT NULL REFERENCES writers (id),
  email TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (provider, subject)
);
CREATE INDEX account_identities_by_writer ON account_identities (writer_id);

-- Who sent it, once signing in is needed to contribute. NULL on rows from before.
ALTER TABLE answers ADD COLUMN writer_id INTEGER;
ALTER TABLE word_submissions ADD COLUMN writer_id INTEGER;
ALTER TABLE word_links ADD COLUMN writer_id INTEGER;
ALTER TABLE proverb_answers ADD COLUMN writer_id INTEGER;
ALTER TABLE proverbs ADD COLUMN writer_id INTEGER;
ALTER TABLE recordings ADD COLUMN writer_id INTEGER;
ALTER TABLE word_recordings ADD COLUMN writer_id INTEGER;
ALTER TABLE dictionary_fixes ADD COLUMN writer_id INTEGER;
