-- Laigelhdan part B (plans/063): a reviewer can tag a corrected sentence with the writing rule it follows.
ALTER TABLE reviews ADD COLUMN style_rule_id INTEGER;
