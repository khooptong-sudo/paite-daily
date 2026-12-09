-- Plan 059 part A: what kind of group this is (a school or a clan can show on a board), and an index for the wall.
ALTER TABLE groups ADD COLUMN kind TEXT NOT NULL DEFAULT 'other' CHECK (kind IN ('family', 'school', 'church', 'clan', 'other'));
CREATE INDEX groups_wall ON groups (public, wall_hidden, kind);
