-- State of Paite (plans/056-state-of-paite.md): one stored report per year, so a page view reads one row.
-- data is JSON of numbers and place/clan counts only. The nightly job rebuilds the current year's draft; a published year is never rebuilt.
CREATE TABLE state_reports (
  year INTEGER PRIMARY KEY,
  data TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  built_at INTEGER NOT NULL,
  published_at INTEGER
);
