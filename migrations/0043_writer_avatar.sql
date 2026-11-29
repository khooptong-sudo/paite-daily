-- Profile picture of a writer: the R2 key (WIKI_FILES, avatars/w<id>-<random>.webp), or NULL for none.
ALTER TABLE writers ADD COLUMN avatar_key TEXT;
