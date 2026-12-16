ALTER TABLE users ADD COLUMN IF NOT EXISTS iban TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS iban_titulaire TEXT;

ALTER TABLE depenses ALTER COLUMN justificatif_fichier DROP NOT NULL;
ALTER TABLE depenses ALTER COLUMN justificatif_nom DROP NOT NULL;

-- Une ligne par personne : chacune paie et se suit séparément.
CREATE TABLE IF NOT EXISTS demandes_paiement (
  id                SERIAL PRIMARY KEY,
  edition_id        INTEGER REFERENCES editions(id) ON DELETE SET NULL,
  objet             TEXT NOT NULL,
  note              TEXT,
  montant           NUMERIC(10, 2) NOT NULL CHECK (montant > 0),
  echeance          DATE,
  beneficiaire      TEXT NOT NULL,
  iban              TEXT NOT NULL,
  destinataire_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  destinataire_nom  TEXT NOT NULL,
  destinataire_email TEXT NOT NULL,
  demandeur_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  demandeur_nom     TEXT NOT NULL,
  statut            TEXT NOT NULL DEFAULT 'a_payer' CHECK (statut IN ('a_payer', 'declare_paye', 'recu', 'annule')),
  email_envoye      BOOLEAN,
  relance_at        TIMESTAMPTZ,
  declare_at        TIMESTAMPTZ,
  recu_le           DATE,
  reference         TEXT,
  traite_par_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  traite_par_nom    TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_demandes_paiement_edition ON demandes_paiement (edition_id, statut);
CREATE INDEX IF NOT EXISTS idx_demandes_paiement_destinataire ON demandes_paiement (destinataire_id, statut);
