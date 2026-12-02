CREATE TABLE writer_phones (phone_id TEXT PRIMARY KEY, writer_id INTEGER NOT NULL REFERENCES writers (id), linked_at INTEGER NOT NULL);
CREATE INDEX writer_phones_by_writer ON writer_phones (writer_id, linked_at);
