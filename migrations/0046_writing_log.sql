-- Every reviewer action on Laikung Pa'n is logged here: who did it, what, and (for edits) what the piece
-- looked like before, so any edit can be put back with Restore.
--
-- writing_id, writer_id and comment_id say what the action touched; each is NULL when it does not apply
-- (a block touches a writer only). No foreign keys, so the log outlives deleted drafts and comments.
-- reviewer_name is the reviewer's name when they acted. summary is a readable line built by the server,
-- e.g. "Edited body (+42/-3 characters), kind poem -> article. Note: fixed numbered list".
-- old_title/old_body/old_kind/old_lang hold the values BEFORE an 'edit' or 'restore'; they are NULL for other actions.
-- Reviewer names and emails are never shown on public pages.
CREATE TABLE writing_log (
  id INTEGER PRIMARY KEY,
  writing_id INTEGER NULL,
  writer_id INTEGER NULL,
  comment_id INTEGER NULL,
  reviewer_email TEXT NOT NULL,
  reviewer_name TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('edit', 'restore', 'approve', 'reject', 'withdraw', 'comment_delete', 'block', 'unblock', 'avatar_remove')),
  summary TEXT NOT NULL,
  old_title TEXT NULL,
  old_body TEXT NULL,
  old_kind TEXT NULL,
  old_lang TEXT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX writing_log_by_piece ON writing_log (writing_id, created_at);
