-- Teaching packs (plans/055-teaching-packs.md): looking a word up by its English meaning (glossary had an index on the Paite side only).
CREATE INDEX IF NOT EXISTS glossary_by_english ON glossary (lower(english));
