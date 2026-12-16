-- Comptabilité de l'ASBL (comptabilité simplifiée de petite association) : exercices, comptes de
-- trésorerie, plan de postes, écritures avec pièce justificative, budget et historique des modifications.
-- Uniquement des créations : aucune table existante n'est modifiée. Rejouée à chaque démarrage, elle
-- ne réinsère les données de départ que dans des tables vides.

-- ── Exercices ──
-- Les dates viennent des statuts et ne sont pas codées en dur : un changement d'exercice se règle ici.
CREATE TABLE IF NOT EXISTS compta_exercices (
  id              SERIAL PRIMARY KEY,
  code            VARCHAR(20) NOT NULL UNIQUE,
  libelle         VARCHAR(120) NOT NULL,
  debut           DATE NOT NULL,
  fin             DATE NOT NULL,
  statut          VARCHAR(10) NOT NULL DEFAULT 'ouvert' CHECK (statut IN ('ouvert', 'cloture')),
  note            TEXT,
  cloture_par_nom TEXT,
  cloture_at      TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (fin > debut)
);

-- Premier exercice : du dépôt de l'acte constitutif au 30 avril 2026 (statuts du 3 juin 2025).
-- Exercice transitoire : du 1er mai 2026 au 31 août 2027, avant le passage à un exercice du
-- 1er septembre au 31 août. Ce changement suppose une modification de l'article 27 des statuts.
INSERT INTO compta_exercices (code, libelle, debut, fin, note)
SELECT * FROM (VALUES
  ('2025-26', 'Premier exercice 2025-2026', DATE '2025-06-20', DATE '2026-04-30', 'Du dépôt de l''acte constitutif au 30 avril 2026.'),
  ('2026-27', 'Exercice transitoire 2026-2027', DATE '2026-05-01', DATE '2027-08-31', 'Exercice de 16 mois avant le passage au 1er septembre - 31 août.')
) AS v(code, libelle, debut, fin, note)
WHERE NOT EXISTS (SELECT 1 FROM compta_exercices);

-- ── Comptes de trésorerie ──
-- Un virement entre deux de ces comptes n'est ni une recette ni une dépense.
CREATE TABLE IF NOT EXISTS compta_comptes (
  id         SERIAL PRIMARY KEY,
  nom        VARCHAR(120) NOT NULL,
  type       VARCHAR(20) NOT NULL CHECK (type IN ('banque', 'caisse', 'en_ligne', 'terminal', 'cashless', 'autre')),
  iban       VARCHAR(50),
  actif      BOOLEAN NOT NULL DEFAULT true,
  ordre      INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_compta_comptes_nom ON compta_comptes (LOWER(TRIM(nom)));

INSERT INTO compta_comptes (nom, type, ordre)
SELECT * FROM (VALUES
  ('Compte courant ING', 'banque', 1),
  ('Caisse espèces', 'caisse', 2),
  ('Stripe (billetterie en ligne)', 'en_ligne', 3),
  ('Terminal de paiement', 'terminal', 4),
  ('Cashless', 'cashless', 5)
) AS v(nom, type, ordre)
WHERE NOT EXISTS (SELECT 1 FROM compta_comptes);

-- Solde de chaque compte au premier jour d'un exercice.
CREATE TABLE IF NOT EXISTS compta_soldes_ouverture (
  exercice_id INTEGER NOT NULL REFERENCES compta_exercices(id) ON DELETE CASCADE,
  compte_id   INTEGER NOT NULL REFERENCES compta_comptes(id) ON DELETE CASCADE,
  montant     NUMERIC(12, 2) NOT NULL DEFAULT 0,
  PRIMARY KEY (exercice_id, compte_id)
);

-- ── Plan de postes ──
-- Chaque poste est rattaché à une rubrique de l'état des recettes et dépenses de la comptabilité
-- simplifiée. Ce rattachement est à valider avec un comptable.
CREATE TABLE IF NOT EXISTS compta_postes (
  id         SERIAL PRIMARY KEY,
  code       VARCHAR(20) NOT NULL UNIQUE,
  libelle    VARCHAR(120) NOT NULL,
  sens       VARCHAR(10) NOT NULL CHECK (sens IN ('recette', 'depense')),
  rubrique   VARCHAR(30) NOT NULL CHECK (rubrique IN (
               'cotisations', 'dons_legs', 'subsides', 'autres_recettes',
               'marchandises', 'remunerations', 'biens_services', 'autres_depenses')),
  actif      BOOLEAN NOT NULL DEFAULT true,
  ordre      INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO compta_postes (code, libelle, sens, rubrique, ordre)
SELECT * FROM (VALUES
  ('R-BILL', 'Billetterie', 'recette', 'autres_recettes', 10),
  ('R-BAR', 'Bar et restauration', 'recette', 'autres_recettes', 20),
  ('R-SPON', 'Sponsoring', 'recette', 'autres_recettes', 30),
  ('R-SUBS', 'Subsides', 'recette', 'subsides', 40),
  ('R-DONS', 'Dons', 'recette', 'dons_legs', 50),
  ('R-COTI', 'Cotisations des membres', 'recette', 'cotisations', 60),
  ('R-MERC', 'Merchandising', 'recette', 'autres_recettes', 70),
  ('R-AUTR', 'Autres recettes', 'recette', 'autres_recettes', 90),
  ('D-BAR', 'Achats bar et restauration', 'depense', 'marchandises', 110),
  ('D-MERC', 'Achats merchandising', 'depense', 'marchandises', 120),
  ('D-ART', 'Artistes', 'depense', 'biens_services', 130),
  ('D-TECH', 'Son, lumière et technique', 'depense', 'biens_services', 140),
  ('D-LOC', 'Location de matériel et infrastructure', 'depense', 'biens_services', 150),
  ('D-COM', 'Communication', 'depense', 'biens_services', 160),
  ('D-SECU', 'Sécurité', 'depense', 'biens_services', 170),
  ('D-LOG', 'Logistique et transport', 'depense', 'biens_services', 180),
  ('D-ASSU', 'Assurances', 'depense', 'biens_services', 190),
  ('D-LOGI', 'Hébergement et logiciels', 'depense', 'biens_services', 200),
  ('D-ADM', 'Frais administratifs et légaux', 'depense', 'biens_services', 210),
  ('D-FRAI', 'Frais bancaires et de paiement', 'depense', 'biens_services', 220),
  ('D-BENE', 'Bénévoles (défraiements, repas)', 'depense', 'remunerations', 230),
  ('D-TAXE', 'Taxes et redevances', 'depense', 'autres_depenses', 240),
  ('D-AUTR', 'Autres dépenses', 'depense', 'autres_depenses', 290)
) AS v(code, libelle, sens, rubrique, ordre)
WHERE NOT EXISTS (SELECT 1 FROM compta_postes);

-- ── Écritures ──
-- Une ligne par recette, dépense ou virement interne. Comptabilité de caisse : une écriture compte
-- dans le résultat à sa date de règlement ; tant qu'elle n'est pas réglée, c'est une créance ou une dette.
-- Le numéro de pièce est continu par exercice (celui de la date de la pièce) et ne se réutilise jamais.
-- Rien ne se supprime : une écriture annulée reste au journal, hors des totaux.
CREATE TABLE IF NOT EXISTS compta_ecritures (
  id                   SERIAL PRIMARY KEY,
  exercice_id          INTEGER NOT NULL REFERENCES compta_exercices(id),
  numero               INTEGER NOT NULL,
  sens                 VARCHAR(10) NOT NULL CHECK (sens IN ('recette', 'depense', 'virement')),
  poste_id             INTEGER REFERENCES compta_postes(id),
  compte_id            INTEGER REFERENCES compta_comptes(id),
  compte_dest_id       INTEGER REFERENCES compta_comptes(id),
  montant              NUMERIC(12, 2) NOT NULL CHECK (montant > 0),
  libelle              TEXT NOT NULL,
  tiers                TEXT,
  date_piece           DATE NOT NULL,
  date_reglement       DATE,
  date_echeance        DATE,
  reference            TEXT,
  etiquette            TEXT,
  edition_id           INTEGER REFERENCES editions(id) ON DELETE SET NULL,
  note                 TEXT,
  justificatif_fichier TEXT,
  justificatif_nom     TEXT,
  source               VARCHAR(30) NOT NULL DEFAULT 'manuel',
  source_id            INTEGER,
  annulee              BOOLEAN NOT NULL DEFAULT false,
  motif_annulation     TEXT,
  annulee_par_nom      TEXT,
  annulee_at           TIMESTAMPTZ,
  version              INTEGER NOT NULL DEFAULT 1,
  cree_par_id          INTEGER,
  cree_par_nom         TEXT NOT NULL,
  modifie_par_nom      TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (exercice_id, numero),
  -- Recette et dépense ont un poste ; un virement relie deux comptes différents et n'a pas de poste.
  CHECK (
    (sens IN ('recette', 'depense') AND poste_id IS NOT NULL AND compte_dest_id IS NULL)
    OR (sens = 'virement' AND poste_id IS NULL AND compte_id IS NOT NULL AND compte_dest_id IS NOT NULL
        AND compte_id <> compte_dest_id AND date_reglement IS NOT NULL)
  ),
  -- Une écriture réglée dit sur quel compte l'argent est passé.
  CHECK (date_reglement IS NULL OR compte_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_compta_ecritures_piece ON compta_ecritures (date_piece);
CREATE INDEX IF NOT EXISTS idx_compta_ecritures_reglement ON compta_ecritures (date_reglement);
CREATE INDEX IF NOT EXISTS idx_compta_ecritures_poste ON compta_ecritures (poste_id);
-- Une même pièce d'un autre module (note de frais, sponsor, Stripe) ne s'importe qu'une fois.
CREATE UNIQUE INDEX IF NOT EXISTS idx_compta_ecritures_source ON compta_ecritures (source, source_id)
  WHERE source <> 'manuel' AND source_id IS NOT NULL AND NOT annulee;

-- ── Budget ──
CREATE TABLE IF NOT EXISTS compta_budgets (
  exercice_id INTEGER NOT NULL REFERENCES compta_exercices(id) ON DELETE CASCADE,
  poste_id    INTEGER NOT NULL REFERENCES compta_postes(id) ON DELETE CASCADE,
  montant     NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (montant >= 0),
  PRIMARY KEY (exercice_id, poste_id)
);

-- ── Historique ──
-- Ajout seul : chaque création, modification ou annulation d'écriture, avec l'état avant et après.
CREATE TABLE IF NOT EXISTS compta_historique (
  id          SERIAL PRIMARY KEY,
  ecriture_id INTEGER NOT NULL REFERENCES compta_ecritures(id) ON DELETE CASCADE,
  action      VARCHAR(20) NOT NULL,
  auteur_nom  TEXT NOT NULL,
  avant       JSONB,
  apres       JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_compta_historique_ecriture ON compta_historique (ecriture_id, id DESC);
