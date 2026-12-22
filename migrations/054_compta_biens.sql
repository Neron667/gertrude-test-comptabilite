-- Patrimoine hors trésorerie : stocks, matériel, cautions versées et autres biens de l'ASBL.
-- Un bien compte dans l'état du patrimoine entre sa date d'entrée et sa date de sortie (vendu,
-- consommé, perdu…). La valeur est une estimation : quantité × valeur unitaire. Rejouable.
CREATE TABLE IF NOT EXISTS compta_biens (
  id SERIAL PRIMARY KEY,
  nom VARCHAR(160) NOT NULL,
  categorie VARCHAR(20) NOT NULL DEFAULT 'materiel' CHECK (categorie IN ('stock', 'materiel', 'caution', 'autre')),
  quantite NUMERIC(10, 2) NOT NULL DEFAULT 1 CHECK (quantite > 0),
  valeur_unitaire NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (valeur_unitaire >= 0),
  lieu VARCHAR(200),
  note TEXT,
  date_entree DATE NOT NULL DEFAULT CURRENT_DATE,
  date_sortie DATE,
  motif_sortie VARCHAR(300),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (date_sortie IS NULL OR date_sortie >= date_entree)
);
CREATE INDEX IF NOT EXISTS compta_biens_dates_idx ON compta_biens (date_entree, date_sortie);
