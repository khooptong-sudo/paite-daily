-- plans/036-doi-snapshots.md: SHA-256 of each dataset file, keyed by its git blob id (content never changes under one id),
-- so a snapshot run hashes only files it has not seen before and stays inside the Worker's subrequest limit.
CREATE TABLE snapshot_hashes (
  blob_sha TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL
);
