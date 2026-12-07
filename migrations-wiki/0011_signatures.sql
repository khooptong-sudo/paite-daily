-- Signed articles: a reviewer signs one version (revision) of an article. Append-only: removal sets removed_at.
CREATE TABLE kb_article_signs (
  id INTEGER PRIMARY KEY,
  article_id INTEGER NOT NULL,
  rev_id INTEGER NOT NULL,
  email TEXT NOT NULL,                  -- lower-case; never shown publicly
  name TEXT NOT NULL,                   -- public name at the time of signing
  role TEXT NOT NULL CHECK (role IN ('author', 'checker')),
  statement TEXT NOT NULL,              -- the words the signer saw
  signed_at INTEGER NOT NULL,
  removed_at INTEGER
);
CREATE UNIQUE INDEX kb_article_signs_live ON kb_article_signs (rev_id, email) WHERE removed_at IS NULL;
CREATE INDEX kb_article_signs_article ON kb_article_signs (article_id);
