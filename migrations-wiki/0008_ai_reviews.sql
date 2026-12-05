-- A reviewer's check of something the AI wrote. kind 'ask' = a cached Ask answer (ref = q_key).
-- Rejecting an answer also deletes it from kb_ask_cache, so it is never shown again.
CREATE TABLE kb_ai_reviews (
  kind TEXT NOT NULL,
  ref TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('approved','rejected')),
  by TEXT NOT NULL,
  note TEXT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (kind, ref)
);
