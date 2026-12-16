-- Notes de frais : une personne avance une dépense, la trésorerie la rembourse.
CREATE TABLE IF NOT EXISTS depenses (
  id                 SERIAL PRIMARY KEY,
  edition_id         INTEGER REFERENCES editions(id) ON DELETE SET NULL,
  demandeur_id       INTEGER REFERENCES users(id) ON DELETE SET NULL,
  demandeur_nom      TEXT NOT NULL,
  demandeur_email    TEXT,
  objet              TEXT NOT NULL,
  fournisseur        TEXT NOT NULL,
  categorie          TEXT NOT NULL,
  montant            NUMERIC(10, 2) NOT NULL CHECK (montant > 0),
  date_depense       DATE NOT NULL,
  titulaire          TEXT NOT NULL,
  iban               TEXT NOT NULL,
  note               TEXT,
  justificatif_fichier TEXT NOT NULL,
  justificatif_nom   TEXT NOT NULL,
  statut             TEXT NOT NULL DEFAULT 'a_rembourser' CHECK (statut IN ('a_rembourser', 'rembourse', 'refuse')),
  montant_rembourse  NUMERIC(10, 2),
  rembourse_le       DATE,
  moyen              TEXT CHECK (moyen IN ('virement', 'especes', 'autre')),
  reference          TEXT,
  motif_refus        TEXT,
  traite_par_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  traite_par_nom     TEXT,
  traite_at          TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_depenses_edition ON depenses (edition_id, statut);
CREATE INDEX IF NOT EXISTS idx_depenses_demandeur ON depenses (demandeur_id, created_at DESC);
