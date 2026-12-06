-- What the nightly off-site job has already copied to Backblaze B2, so it only sends new or changed R2 objects.
CREATE TABLE offsite_copies (bucket TEXT NOT NULL, key TEXT NOT NULL, etag TEXT NOT NULL, size INTEGER NOT NULL, copied_at INTEGER NOT NULL, PRIMARY KEY (bucket, key));
