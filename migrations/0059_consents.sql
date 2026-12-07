-- Consent records (plans/031-consent-records.md): who agreed, to what, and when, for every item people send.
-- Append-only in code: a row is never changed except to set withdrawn_at and withdrawn_reason, and never deleted.
-- who is internal (phone, writer or reviewer email) and is never shown publicly or exported.
CREATE TABLE consents (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  item_id TEXT NOT NULL,
  who TEXT,
  who_name TEXT,
  licence TEXT NOT NULL,
  terms TEXT NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('checkbox', 'notice', 'reviewer', 'backfill')),
  evidence TEXT,
  recorded_by TEXT,
  at INTEGER NOT NULL,
  withdrawn_at INTEGER,
  withdrawn_reason TEXT
);
CREATE INDEX consents_item ON consents (kind, item_id);

-- Backfill: one row per item already stored. Times become ms epoch the way each table stores them.
INSERT INTO consents (kind, item_id, who, who_name, licence, terms, method, at) SELECT 'recording', CAST(id AS TEXT), 'phone:' || phone_id, contributor_name, consent, consent, 'backfill', CAST(strftime('%s', created_at) AS INTEGER) * 1000 FROM recordings;
INSERT INTO consents (kind, item_id, who, who_name, licence, terms, method, at) SELECT 'word_recording', CAST(id AS TEXT), 'phone:' || phone_id, contributor_name, consent, consent, 'backfill', CAST(strftime('%s', created_at) AS INTEGER) * 1000 FROM word_recordings;
INSERT INTO consents (kind, item_id, who, who_name, licence, terms, method, at) SELECT 'answer', CAST(id AS TEXT), 'phone:' || phone_id, contributor_name, licence, 'Recorded before consent records began (7 Dec 2026). Licence taken from the item.', 'backfill', CAST(strftime('%s', created_at) AS INTEGER) * 1000 FROM answers;
INSERT INTO consents (kind, item_id, who, who_name, licence, terms, method, at) SELECT 'writing', CAST(w.id AS TEXT), 'writer:' || w.writer_id, r.name, w.licence, 'Recorded before consent records began (7 Dec 2026). Licence taken from the item.', 'backfill', COALESCE(w.agreed_at, w.created_at) FROM writings w JOIN writers r ON r.id = w.writer_id WHERE w.agreed_at IS NOT NULL;
INSERT INTO consents (kind, item_id, who, who_name, licence, terms, method, at) SELECT 'book', CAST(id AS TEXT), 'reviewer:' || added_by, author, 'permission', 'Recorded before consent records began (7 Dec 2026). Added by a reviewer with the author''s permission. Read online: ' || CASE WHEN readable = 1 THEN 'yes' ELSE 'no' END || '. Download: ' || CASE WHEN downloadable = 1 THEN 'yes' ELSE 'no' END || '.', 'backfill', created_at FROM books;
INSERT INTO consents (kind, item_id, who, who_name, licence, terms, method, at) SELECT 'proverb_answer', CAST(id AS TEXT), 'phone:' || phone_id, contributor_name, 'none-shown', 'Sent before a licence notice was shown on this form.', 'backfill', CAST(strftime('%s', created_at) AS INTEGER) * 1000 FROM proverb_answers;
INSERT INTO consents (kind, item_id, who, who_name, licence, terms, method, at) SELECT 'word_submission', CAST(id AS TEXT), 'phone:' || phone_id, contributor_name, 'none-shown', 'Sent before a licence notice was shown on this form.', 'backfill', CAST(strftime('%s', created_at) AS INTEGER) * 1000 FROM word_submissions;
INSERT INTO consents (kind, item_id, who, who_name, licence, terms, method, at) SELECT 'dictionary_fix', CAST(id AS TEXT), 'phone:' || phone_id, name, 'none-shown', 'Sent before a licence notice was shown on this form.', 'backfill', created_at FROM dictionary_fixes;
