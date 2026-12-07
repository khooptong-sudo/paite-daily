-- Plan 043 part B: one-time codes for signing in with WhatsApp. The browser keeps a random token (only its SHA-256 is
-- stored here); the person sends the code from WhatsApp; the webhook records the phone number on the row.
-- The phone number lives here only until the row is pruned after it expires, and in account_identities as the subject.
CREATE TABLE wa_logins (
  code TEXT PRIMARY KEY,
  browser_hash TEXT NOT NULL,
  next TEXT,
  connect_writer_id INTEGER,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  phone TEXT,
  profile_name TEXT,
  confirmed_at INTEGER,
  used_at INTEGER
);
CREATE INDEX wa_logins_by_browser ON wa_logins (browser_hash, created_at);
