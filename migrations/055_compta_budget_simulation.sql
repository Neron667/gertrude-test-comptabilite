-- Budget : version exportée du simulateur et verrouillage.
-- simulation : hypothèses et résultats du simulateur au moment de l'export (JSON), pour les afficher
-- avec le budget et pouvoir les reprendre dans le simulateur. verrouillee : montants figés, plus de
-- saisie ni de recalcul tant que la version n'est pas déverrouillée. Rejouable.
ALTER TABLE compta_budget_versions ADD COLUMN IF NOT EXISTS simulation JSONB;
ALTER TABLE compta_budget_versions ADD COLUMN IF NOT EXISTS verrouillee BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE compta_budget_versions ADD COLUMN IF NOT EXISTS verrouillee_par_nom TEXT;
ALTER TABLE compta_budget_versions ADD COLUMN IF NOT EXISTS verrouillee_at TIMESTAMPTZ;
