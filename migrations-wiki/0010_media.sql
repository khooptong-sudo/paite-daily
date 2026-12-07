-- A source that is a recording, not text: NULL or 'audio'. Its passages are time marks ("12:30").
ALTER TABLE kb_sources ADD COLUMN media TEXT;
