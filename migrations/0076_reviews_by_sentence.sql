-- Reviews by sentence: the dictionary sentence search (src/dictionary.ts searchSentences) looked up each
-- verified sentence's latest review with a full scan of reviews, ~2.3M rows read per search (8 Dec 2026,
-- $92 of D1 reads). Applied to live by hand on 8 Dec 2026; IF NOT EXISTS keeps this file safe to re-run.
CREATE INDEX IF NOT EXISTS reviews_by_sentence ON reviews (sentence_id, id);
