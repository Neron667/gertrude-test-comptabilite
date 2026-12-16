-- Comptabilité, deuxième vague : banque et rapprochement, membres et cotisations, caisses du festival,
-- fréquentation, subsides, versions de budget, échéances légales et paramètres.
-- Ajouts uniquement (tables, colonnes et données de départ), rejouables à chaque démarrage.

-- ── Paramètres simples (seuil d'alerte de trésorerie, cotisation annuelle) ──
CREATE TABLE IF NOT EXISTS compta_parametres (
  cle    VARCHAR(60) PRIMARY KEY,
  valeur TEXT NOT NULL
);
INSERT INTO compta_parametres (cle, valeur) VALUES ('seuil_tresorerie', '200'), ('cotisation_montant', '12'), ('alerte_sponsor_jours', '30'),
  ('nom_asbl', 'Gertrude Festival ASBL'), ('numero_entreprise', '1024.526.866')
ON CONFLICT (cle) DO NOTHING;

-- ── Comptes de membres ──
-- Un compte « membre » suit ce qu'une personne a avancé pour l'ASBL et ce qui lui a été rendu :
-- une dépense payée de sa poche passe par son compte, un remboursement est un virement vers lui.
-- Solde négatif : l'ASBL lui doit de l'argent.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'compta_comptes_type_check'
              AND pg_get_constraintdef(oid) NOT LIKE '%membre%') THEN
    ALTER TABLE compta_comptes DROP CONSTRAINT compta_comptes_type_check;
    ALTER TABLE compta_comptes ADD CONSTRAINT compta_comptes_type_check
      CHECK (type IN ('banque', 'caisse', 'en_ligne', 'terminal', 'cashless', 'membre', 'autre'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS compta_membres (
  id         SERIAL PRIMARY KEY,
  nom        VARCHAR(160) NOT NULL,
  email      VARCHAR(255),
  user_id    INTEGER,
  compte_id  INTEGER REFERENCES compta_comptes(id) ON DELETE SET NULL,
  effectif   BOOLEAN NOT NULL DEFAULT true,
  actif      BOOLEAN NOT NULL DEFAULT true,
  note       TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_compta_membres_nom ON compta_membres (LOWER(TRIM(nom)));

-- Une écriture peut concerner un membre (cotisation, avance) ; la période dit quelle cotisation est payée.
ALTER TABLE compta_ecritures ADD COLUMN IF NOT EXISTS membre_id INTEGER REFERENCES compta_membres(id) ON DELETE SET NULL;
ALTER TABLE compta_ecritures ADD COLUMN IF NOT EXISTS periode_cotisation VARCHAR(20);
CREATE INDEX IF NOT EXISTS idx_compta_ecritures_membre ON compta_ecritures (membre_id);

-- ── Banque : extraits importés et rapprochement ──
CREATE TABLE IF NOT EXISTS compta_banque_imports (
  id              SERIAL PRIMARY KEY,
  compte_id       INTEGER NOT NULL REFERENCES compta_comptes(id),
  fichier_nom     TEXT,
  format          VARCHAR(20) NOT NULL,
  nb_lignes       INTEGER NOT NULL DEFAULT 0,
  nb_nouvelles    INTEGER NOT NULL DEFAULT 0,
  importe_par_nom TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS compta_banque_lignes (
  id                SERIAL PRIMARY KEY,
  compte_id         INTEGER NOT NULL REFERENCES compta_comptes(id),
  import_id         INTEGER REFERENCES compta_banque_imports(id) ON DELETE SET NULL,
  date_operation    DATE NOT NULL,
  date_valeur       DATE,
  montant           NUMERIC(12, 2) NOT NULL,
  contrepartie_nom  TEXT,
  contrepartie_iban VARCHAR(50),
  communication     TEXT,
  libelle           TEXT,
  reference_banque  VARCHAR(60),
  empreinte         VARCHAR(64) NOT NULL,
  statut            VARCHAR(12) NOT NULL DEFAULT 'a_traiter' CHECK (statut IN ('a_traiter', 'rapproche', 'ignore')),
  note              TEXT,
  traite_par_nom    TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (compte_id, empreinte)
);
CREATE INDEX IF NOT EXISTS idx_compta_banque_lignes_statut ON compta_banque_lignes (compte_id, statut, date_operation);

-- Une ligne bancaire peut régler plusieurs écritures (un versement SumUp = entrées + bar − frais) ;
-- une écriture n'est rapprochée que d'une seule ligne.
CREATE TABLE IF NOT EXISTS compta_rapprochements (
  ligne_id    INTEGER NOT NULL REFERENCES compta_banque_lignes(id) ON DELETE CASCADE,
  ecriture_id INTEGER NOT NULL UNIQUE REFERENCES compta_ecritures(id) ON DELETE CASCADE,
  PRIMARY KEY (ligne_id, ecriture_id)
);

-- ── Caisses du festival ──
-- Fond de caisse, paiements faits en liquide, comptage final et dépôt en banque. La clôture produit les
-- écritures : le fond et le dépôt sont des virements entre comptes, jamais des recettes ni des dépenses.
CREATE TABLE IF NOT EXISTS compta_caisses (
  id               SERIAL PRIMARY KEY,
  edition_id       INTEGER REFERENCES editions(id) ON DELETE SET NULL,
  nom              VARCHAR(120) NOT NULL,
  compte_id        INTEGER NOT NULL REFERENCES compta_comptes(id),
  date_caisse      DATE NOT NULL,
  fond_initial     NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (fond_initial >= 0),
  fond_compte_id   INTEGER REFERENCES compta_comptes(id),
  comptage_final   NUMERIC(12, 2) CHECK (comptage_final >= 0),
  detail_comptage  JSONB,
  poste_ventes_id  INTEGER REFERENCES compta_postes(id),
  recette_attendue NUMERIC(12, 2),
  depot_compte_id  INTEGER REFERENCES compta_comptes(id),
  date_depot       DATE,
  statut           VARCHAR(10) NOT NULL DEFAULT 'ouverte' CHECK (statut IN ('ouverte', 'cloturee')),
  note             TEXT,
  cloture_par_nom  TEXT,
  cloture_at       TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS compta_caisse_paiements (
  id        SERIAL PRIMARY KEY,
  caisse_id INTEGER NOT NULL REFERENCES compta_caisses(id) ON DELETE CASCADE,
  libelle   TEXT NOT NULL,
  tiers     TEXT,
  poste_id  INTEGER NOT NULL REFERENCES compta_postes(id),
  montant   NUMERIC(12, 2) NOT NULL CHECK (montant > 0)
);

-- ── Fréquentation par édition et par canal ──
CREATE TABLE IF NOT EXISTS compta_frequentation (
  edition_id INTEGER NOT NULL REFERENCES editions(id) ON DELETE CASCADE,
  canal      VARCHAR(20) NOT NULL CHECK (canal IN ('en_ligne', 'terminal', 'especes', 'virement', 'invitations', 'autre')),
  nombre     INTEGER NOT NULL DEFAULT 0 CHECK (nombre >= 0),
  PRIMARY KEY (edition_id, canal)
);

-- ── Subsides ──
CREATE TABLE IF NOT EXISTS compta_subsides (
  id                    SERIAL PRIMARY KEY,
  organisme             VARCHAR(160) NOT NULL,
  objet                 TEXT NOT NULL,
  edition_id            INTEGER REFERENCES editions(id) ON DELETE SET NULL,
  statut                VARCHAR(12) NOT NULL DEFAULT 'a_preparer'
                        CHECK (statut IN ('a_preparer', 'demande', 'accorde', 'refuse', 'recu', 'justifie')),
  montant_demande       NUMERIC(12, 2),
  date_demande          DATE,
  montant_accorde       NUMERIC(12, 2),
  date_decision         DATE,
  echeance_justification DATE,
  etiquette             VARCHAR(120),
  note                  TEXT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ── Versions de budget par édition ──
-- Le budget de référence d'une édition sert aux comparaisons ; les autres versions (révisions,
-- scénarios) se comparent à côté. Le nombre de participants sert aux scénarios et au seuil de rentabilité.
CREATE TABLE IF NOT EXISTS compta_budget_versions (
  id           SERIAL PRIMARY KEY,
  edition_id   INTEGER NOT NULL REFERENCES editions(id) ON DELETE CASCADE,
  nom          VARCHAR(120) NOT NULL,
  reference    BOOLEAN NOT NULL DEFAULT false,
  participants INTEGER CHECK (participants >= 0),
  note         TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_compta_budget_reference ON compta_budget_versions (edition_id) WHERE reference;
CREATE TABLE IF NOT EXISTS compta_budget_lignes (
  version_id INTEGER NOT NULL REFERENCES compta_budget_versions(id) ON DELETE CASCADE,
  poste_id   INTEGER NOT NULL REFERENCES compta_postes(id) ON DELETE CASCADE,
  montant    NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (montant >= 0),
  PRIMARY KEY (version_id, poste_id)
);

-- Reprise du budget par édition (migration 048) dans une version de référence, une seule fois.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM compta_budget_versions) AND to_regclass('compta_budgets_edition') IS NOT NULL THEN
    INSERT INTO compta_budget_versions (edition_id, nom, reference)
    SELECT DISTINCT edition_id, 'Budget', true FROM compta_budgets_edition;
    INSERT INTO compta_budget_lignes (version_id, poste_id, montant)
    SELECT v.id, b.poste_id, b.montant FROM compta_budgets_edition b JOIN compta_budget_versions v ON v.edition_id = b.edition_id;
  END IF;
END $$;

-- Postes qui suivent le nombre de participants : scénarios et seuil de rentabilité.
ALTER TABLE compta_postes ADD COLUMN IF NOT EXISTS variable BOOLEAN NOT NULL DEFAULT false;
UPDATE compta_postes SET variable = true WHERE code IN ('R-BILL', 'R-BAR', 'D-BAR') AND NOT variable
  AND NOT EXISTS (SELECT 1 FROM compta_parametres WHERE cle = 'postes_variables_initialises');
INSERT INTO compta_parametres (cle, valeur) VALUES ('postes_variables_initialises', 'oui') ON CONFLICT (cle) DO NOTHING;

-- ── Échéances (légales et autres) ──
CREATE TABLE IF NOT EXISTS compta_echeances (
  id            SERIAL PRIMARY KEY,
  titre         VARCHAR(200) NOT NULL,
  description   TEXT,
  date_limite   DATE NOT NULL,
  categorie     VARCHAR(12) NOT NULL DEFAULT 'autre' CHECK (categorie IN ('legal', 'subside', 'assurance', 'autre')),
  exercice_id   INTEGER REFERENCES compta_exercices(id) ON DELETE CASCADE,
  cle_auto      VARCHAR(80) UNIQUE,
  fait_le       DATE,
  fait_par_nom  TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
