-- Plan 043: every reviewer and admin gets a writer account (email confirmed: the owner added them by email, and
-- their password came from an emailed link), and keeps their password. Safe to run twice; each statement only adds what is missing.
INSERT INTO writers (email, name, slug, email_verified_at, created_at)
SELECT e.email,
  CASE WHEN length(trim(COALESCE(MIN(r.name), ''))) BETWEEN 2 AND 60 THEN trim(MIN(r.name))
       WHEN length(trim(substr(e.email, 1, instr(e.email, '@') - 1))) BETWEEN 2 AND 60 THEN trim(substr(e.email, 1, instr(e.email, '@') - 1))
       ELSE 'Paite Daily friend' END,
  'u-' || lower(hex(randomblob(5))),
  CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM (SELECT lower(trim(email)) AS email FROM reviewers WHERE removed_at IS NULL UNION SELECT lower(trim(email)) FROM admins UNION SELECT lower(trim(email)) FROM reviewer_passwords UNION SELECT lower(trim(email)) FROM admin_passwords) e
LEFT JOIN reviewers r ON lower(trim(r.email)) = e.email AND r.removed_at IS NULL
WHERE e.email LIKE '_%@_%._%' AND NOT EXISTS (SELECT 1 FROM writers w WHERE w.email = e.email)
GROUP BY e.email;

INSERT INTO writer_passwords (writer_id, hash, salt, iterations, updated_at)
SELECT w.id, p.hash, p.salt, p.iterations, p.updated_at FROM reviewer_passwords p JOIN writers w ON w.email = lower(trim(p.email))
WHERE w.email_verified_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM writer_passwords x WHERE x.writer_id = w.id);

INSERT INTO writer_passwords (writer_id, hash, salt, iterations, updated_at)
SELECT w.id, p.hash, p.salt, p.iterations, p.updated_at FROM admin_passwords p JOIN writers w ON w.email = lower(trim(p.email))
WHERE w.email_verified_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM writer_passwords x WHERE x.writer_id = w.id);
