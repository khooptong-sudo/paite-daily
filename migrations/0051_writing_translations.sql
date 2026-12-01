-- A piece can be the translation of another published piece (for example the English version of a
-- Paite original). The piece page links the two both ways, and the open dataset records the pair
-- (wiki sources.jsonl `translation_of`), which makes it parallel text.
ALTER TABLE writings ADD COLUMN translation_of INTEGER REFERENCES writings (id);
CREATE INDEX IF NOT EXISTS writings_by_translation ON writings (translation_of);
