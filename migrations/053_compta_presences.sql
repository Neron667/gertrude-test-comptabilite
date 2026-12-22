-- Fréquentation : billets payés mais non utilisés (personnes absentes), pour distinguer les billets
-- payés (billetterie) des personnes présentes (bar, nourriture, coûts par personne). Rejouable.
ALTER TABLE compta_frequentation DROP CONSTRAINT IF EXISTS compta_frequentation_canal_check;
ALTER TABLE compta_frequentation ADD CONSTRAINT compta_frequentation_canal_check
  CHECK (canal IN ('en_ligne', 'terminal', 'especes', 'virement', 'invitations', 'autre', 'absents'));
