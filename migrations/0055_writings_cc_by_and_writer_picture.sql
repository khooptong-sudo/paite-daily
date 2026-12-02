-- Owner, 2 Dec 2026: the three Laikung Pa'n pieces from Pu Vungzamuan Valte's wiki sources
-- (3404, 3598, 3627, already CC BY 4.0 in the open dataset with his consent) carry the same licence on the site.
UPDATE writings SET licence = 'CC-BY-4.0' WHERE id IN (1, 2, 3) AND licence = 'permission';

-- His profile picture (sent by the owner; background cleaned). The object is put in R2 before this runs.
UPDATE writers SET avatar_key = 'avatars/w1-5a17c0de2d0c2026.webp' WHERE id = 1 AND avatar_key IS NULL;
