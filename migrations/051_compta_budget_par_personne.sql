-- Budget : postes variables calculés par participant à partir de l'édition précédente.
-- auto_variables : la version calcule ses postes variables (billetterie, bar, achats du bar…) en
-- multipliant ses participants prévus par le montant par participant réalisé à l'édition précédente.
-- Les versions existantes gardent leurs montants saisis (false) ; les nouvelles versions calculent (true).
-- par_personne : montant par participant imposé pour un poste, à la place de celui de l'édition précédente.
-- Rejouable.
ALTER TABLE compta_budget_versions ADD COLUMN IF NOT EXISTS auto_variables BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE compta_budget_versions ALTER COLUMN auto_variables SET DEFAULT true;
ALTER TABLE compta_budget_lignes ADD COLUMN IF NOT EXISTS par_personne NUMERIC(10,2) CHECK (par_personne IS NULL OR par_personne >= 0);
