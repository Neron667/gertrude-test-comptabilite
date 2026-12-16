-- Points à sous-votes : un point (est_point) regroupe des résolutions votées une à une
-- (parent_id). Il n'est jamais mis au vote ; son mode et sa majorité servent de valeurs
-- proposées à ses sous-votes.
ALTER TABLE vote_resolutions ADD COLUMN IF NOT EXISTS est_point BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE vote_resolutions ADD COLUMN IF NOT EXISTS parent_id INTEGER REFERENCES vote_resolutions(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_vote_resolutions_parent ON vote_resolutions (parent_id);
