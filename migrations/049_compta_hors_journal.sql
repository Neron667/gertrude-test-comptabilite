-- Montants d'une édition tenus hors du journal de l'ASBL, par poste : une édition antérieure à la
-- comptabilité du site, ou dont l'argent est passé par des avances de membres et du liquide sans
-- jamais toucher le compte de l'ASBL. Ils s'ajoutent aux écritures dans la vue par édition, jamais
-- au résultat d'un exercice ni à la trésorerie. Uniquement une création, rejouable.
CREATE TABLE IF NOT EXISTS compta_edition_hors_journal (
  edition_id INTEGER NOT NULL REFERENCES editions(id) ON DELETE CASCADE,
  poste_id   INTEGER NOT NULL REFERENCES compta_postes(id) ON DELETE CASCADE,
  montant    NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (montant >= 0),
  note       TEXT,
  PRIMARY KEY (edition_id, poste_id)
);
