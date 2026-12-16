-- Suivi commercial des sponsors, séparé de la table `sponsors` qui alimente le site public :
-- un prospect n'y apparaît jamais. `sponsor_id` relie la fiche au sponsor affiché, s'il existe.
CREATE TABLE IF NOT EXISTS sponsor_fiches (
  id                 SERIAL PRIMARY KEY,
  sponsor_id         INTEGER UNIQUE REFERENCES sponsors(id) ON DELETE SET NULL,
  nom                TEXT NOT NULL,
  statut             TEXT NOT NULL DEFAULT 'a_contacter'
                     CHECK (statut IN ('a_contacter', 'contacte', 'en_discussion', 'accord', 'paye', 'refuse')),
  responsable_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  contact_nom        TEXT,
  contact_email      TEXT,
  contact_telephone  TEXT,
  site_web           TEXT,
  montant            NUMERIC(10, 2),
  prochaine_action   TEXT,
  prochaine_date     DATE,
  notes              TEXT,
  version            INTEGER NOT NULL DEFAULT 1,
  modifie_par        TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sponsor_fiches_nom ON sponsor_fiches (LOWER(TRIM(nom)));
CREATE INDEX IF NOT EXISTS idx_sponsor_fiches_responsable ON sponsor_fiches (responsable_id);

-- Journal en ajout seul : il garde l'auteur même si son compte disparaît.
CREATE TABLE IF NOT EXISTS sponsor_activites (
  id           SERIAL PRIMARY KEY,
  fiche_id     INTEGER NOT NULL REFERENCES sponsor_fiches(id) ON DELETE CASCADE,
  type         TEXT NOT NULL
               CHECK (type IN ('creation', 'modification', 'statut', 'responsable', 'note', 'appel', 'rendez_vous',
                               'email_panel', 'email_externe', 'email_recu')),
  auteur_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  auteur_nom   TEXT NOT NULL,
  detail       TEXT,
  email_dest   TEXT,
  email_sujet  TEXT,
  email_envoye BOOLEAN,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sponsor_activites_fiche ON sponsor_activites (fiche_id, id DESC);
