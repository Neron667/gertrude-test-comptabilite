-- Prêts de matériel : ce que l'ASBL prête (cruches, gobelets, matériel…), à qui, depuis quand,
-- retour prévu, caution, et retour. Lié au besoin à un bien du patrimoine. Rejouable.
CREATE TABLE IF NOT EXISTS compta_prets (
  id SERIAL PRIMARY KEY,
  objet VARCHAR(200) NOT NULL,
  bien_id INTEGER REFERENCES compta_biens(id) ON DELETE SET NULL,
  quantite NUMERIC(10, 2) NOT NULL DEFAULT 1 CHECK (quantite > 0),
  emprunteur VARCHAR(200) NOT NULL,
  contact VARCHAR(200),
  date_pret DATE NOT NULL DEFAULT CURRENT_DATE,
  retour_prevu DATE,
  caution NUMERIC(10, 2) CHECK (caution IS NULL OR caution >= 0),
  rendu_le DATE,
  etat_retour VARCHAR(300),
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (retour_prevu IS NULL OR retour_prevu >= date_pret),
  CHECK (rendu_le IS NULL OR rendu_le >= date_pret)
);
CREATE INDEX IF NOT EXISTS compta_prets_ouverts_idx ON compta_prets (rendu_le) WHERE rendu_le IS NULL;
