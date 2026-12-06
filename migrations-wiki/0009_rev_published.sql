ALTER TABLE kb_article_revs ADD COLUMN published_at INTEGER;
UPDATE kb_article_revs SET published_at = (SELECT a.published_at FROM kb_articles a WHERE a.rev_id = kb_article_revs.id AND a.status = 'published') WHERE id IN (SELECT rev_id FROM kb_articles WHERE status = 'published' AND rev_id IS NOT NULL);
