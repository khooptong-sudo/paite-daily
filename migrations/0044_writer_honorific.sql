-- Respect form shown before the name in formal lines ("Pu" for men, "Pi" for women).
-- Set by the writer or a reviewer, never inferred from the name.
ALTER TABLE writers ADD COLUMN honorific TEXT NULL CHECK (honorific IN ('Pu','Pi'));
