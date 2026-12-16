-- Suivi annuel d'un sponsor : statut, montant, contreparties et prochaine action propres à chaque
-- édition. Contacts, responsable, notes et journal restent sur la fiche, communs à toutes les éditions.
-- Les colonnes annuelles de sponsor_fiches sont gardées pour compatibilité mais ne sont plus lues.
-- La reprise ne se fait qu'à la création de la table : relancée à chaque démarrage, elle ajouterait
-- à l'édition courante des fiches qui n'y figurent pas volontairement.
DO $$
BEGIN
  IF to_regclass('sponsor_editions') IS NULL THEN
    CREATE TABLE sponsor_editions (
      id                SERIAL PRIMARY KEY,
      fiche_id          INTEGER NOT NULL REFERENCES sponsor_fiches(id) ON DELETE CASCADE,
      edition_id        INTEGER NOT NULL REFERENCES editions(id) ON DELETE CASCADE,
      statut            TEXT NOT NULL DEFAULT 'a_contacter'
                        CHECK (statut IN ('a_contacter', 'contacte', 'en_discussion', 'accord', 'paye', 'refuse')),
      montant           NUMERIC(10, 2),
      contreparties     TEXT,
      prochaine_action  TEXT,
      prochaine_date    DATE,
      created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (fiche_id, edition_id)
    );

    INSERT INTO sponsor_editions (fiche_id, edition_id, statut, montant, prochaine_action, prochaine_date)
    SELECT f.id, e.id, f.statut, f.montant, f.prochaine_action, f.prochaine_date
      FROM sponsor_fiches f
     CROSS JOIN (SELECT id FROM editions ORDER BY courante DESC, annee DESC, id DESC LIMIT 1) e
    ON CONFLICT (fiche_id, edition_id) DO NOTHING;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_sponsor_editions_edition ON sponsor_editions (edition_id, statut);
