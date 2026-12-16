-- Index de lecture : billets d'un compte (Mes billets, suppression de compte) et types d'une édition
CREATE INDEX IF NOT EXISTS billets_emis_user_idx ON billets_emis (user_id);
CREATE INDEX IF NOT EXISTS billets_edition_idx ON billets (edition_id);
