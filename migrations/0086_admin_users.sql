-- The admin users list reads each account's last sign-in; writer_sessions had no index on writer_id.
CREATE INDEX IF NOT EXISTS writer_sessions_by_writer ON writer_sessions (writer_id, created_at);
