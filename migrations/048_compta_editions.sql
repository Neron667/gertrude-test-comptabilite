-- Comptabilité par édition du festival : budget propre à chaque édition, à côté du budget par exercice.
-- Une édition peut chevaucher deux exercices (préparation avant la clôture, festival après) : son budget
-- ne se range donc pas dans un exercice. Uniquement des créations, rejouables à chaque démarrage.
CREATE TABLE IF NOT EXISTS compta_budgets_edition (
  edition_id INTEGER NOT NULL REFERENCES editions(id) ON DELETE CASCADE,
  poste_id   INTEGER NOT NULL REFERENCES compta_postes(id) ON DELETE CASCADE,
  montant    NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (montant >= 0),
  PRIMARY KEY (edition_id, poste_id)
);

-- Recette tenue dans les comptes des éditions précédentes : stands associatifs, foodtrucks et leurs redevances.
INSERT INTO compta_postes (code, libelle, sens, rubrique, ordre)
SELECT 'R-STAN', 'Stands et redevances (foodtrucks, associations)', 'recette', 'autres_recettes', 75
WHERE NOT EXISTS (SELECT 1 FROM compta_postes WHERE code = 'R-STAN');
