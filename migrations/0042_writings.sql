-- Writings: articles, poems, stories and notes by community writers. Writers have their own accounts
-- (email + password, same PBKDF2 scheme as reviewers) and their own cookie. A reviewer approves every
-- piece and every edit of a published piece before it is public. Approved pieces also become approved
-- wiki sources (kb_source_id) so they are part of the open dataset. Licence is CC BY 4.0 for every piece.
CREATE TABLE writers (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,          -- lower-case
  name TEXT NOT NULL CHECK (length(name) BETWEEN 2 AND 60),
  slug TEXT NOT NULL UNIQUE,           -- from the name, made unique; used in /writings/by/<slug>
  bio TEXT CHECK (bio IS NULL OR length(bio) <= 300),
  email_verified_at INTEGER,
  created_at INTEGER NOT NULL,
  blocked_at INTEGER                   -- a blocked writer cannot sign in or submit
);

-- PBKDF2-SHA256, exactly as reviewer_passwords.
CREATE TABLE writer_passwords (
  writer_id INTEGER PRIMARY KEY REFERENCES writers (id),
  hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  iterations INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Only the SHA-256 of the cookie token is stored. 30 days.
CREATE TABLE writer_sessions (
  token_hash TEXT PRIMARY KEY,
  writer_id INTEGER NOT NULL REFERENCES writers (id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

-- One-time emailed links: 'verify' lasts 24 hours, 'reset' one hour. Only the SHA-256 of the token is stored.
CREATE TABLE writer_links (
  token_hash TEXT PRIMARY KEY,
  writer_id INTEGER NOT NULL REFERENCES writers (id),
  purpose TEXT NOT NULL CHECK (purpose IN ('verify', 'reset')),
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);

-- Rate limits for sign-in, sign-up, links and comments. key is 'login:<email>', 'login-ip:<hash>', 'signup-ip:<hash>',
-- 'link:<email>', 'link-ip:<hash>', 'comment:<addressKey>' or 'commentp:<writingId>:<addressKey>'.
CREATE TABLE writer_attempts (
  id INTEGER PRIMARY KEY,
  key TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX writer_attempts_key ON writer_attempts (key, at);

CREATE TABLE writings (
  id INTEGER PRIMARY KEY,
  writer_id INTEGER NOT NULL REFERENCES writers (id),
  kind TEXT NOT NULL CHECK (kind IN ('article', 'poem', 'story', 'note')),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 100000),   -- WhatsApp markers, rendered by marks.ts
  lang TEXT NOT NULL CHECK (lang IN ('pck', 'en', 'mixed')),
  status TEXT NOT NULL CHECK (status IN ('draft', 'pending', 'published', 'rejected', 'withdrawn')),
  slug TEXT UNIQUE,                    -- '<title-slug>-<id>', set on first publish
  licence TEXT NOT NULL DEFAULT 'CC-BY-4.0',
  agreed_at INTEGER,                   -- when the writer ticked the licence box
  pending_title TEXT,                  -- an edit of a published piece, waiting for review
  pending_body TEXT,
  edit_submitted_at INTEGER,           -- when the writer sent that edit for review (a saved edit is not in the reviewers' queue until then)
  review_note TEXT,
  reviewed_by TEXT,                    -- the reviewer's email
  kb_source_id INTEGER,                -- the approved wiki source holding the published text
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  published_at INTEGER
);
CREATE INDEX writings_by_writer ON writings (writer_id, updated_at);
CREATE INDEX writings_by_status ON writings (status, published_at);

-- Read counts per piece, day (IST) and place. Counts only, no visitor data.
CREATE TABLE writing_reads (
  writing_id INTEGER NOT NULL REFERENCES writings (id),
  day TEXT NOT NULL,
  country TEXT NOT NULL,
  region TEXT NOT NULL,
  city TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (writing_id, day, country, region, city)
);

-- Dedupe: one read per daily visitor code (salted, changes every day, no IP) per piece. Rows older than 2 days are deleted.
CREATE TABLE writing_read_seen (
  writing_id INTEGER NOT NULL,
  day TEXT NOT NULL,
  code TEXT NOT NULL,
  PRIMARY KEY (writing_id, day, code)
);

-- Comments show at once, with the name only. The WhatsApp number is encrypted (AES-GCM, info 'writing_comments.phone')
-- and only reviewers can read it.
CREATE TABLE writing_comments (
  id INTEGER PRIMARY KEY,
  writing_id INTEGER NOT NULL REFERENCES writings (id),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 2 AND 60),
  phone_cipher TEXT NOT NULL,
  phone_iv TEXT NOT NULL,
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 1000),
  created_at INTEGER NOT NULL,
  deleted_at INTEGER,
  deleted_by TEXT
);
CREATE INDEX writing_comments_by_piece ON writing_comments (writing_id, created_at);
