CREATE TABLE IF NOT EXISTS mail_tags (
  id SERIAL PRIMARY KEY,
  nom TEXT NOT NULL,
  couleur TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS mail_tags_nom_idx ON mail_tags (LOWER(nom));

CREATE TABLE IF NOT EXISTS mail_gestion (
  cle TEXT PRIMARY KEY,
  statut TEXT CHECK (statut IN ('a_traiter', 'en_cours', 'en_attente', 'traite')),
  assigne_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  dossier TEXT NOT NULL,
  uid INTEGER NOT NULL,
  sujet TEXT NOT NULL DEFAULT '',
  expediteur_nom TEXT NOT NULL DEFAULT '',
  expediteur_email TEXT NOT NULL DEFAULT '',
  date_message TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  modifie_par TEXT,
  modifie_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS mail_gestion_statut_idx ON mail_gestion (statut, date_message DESC);
CREATE INDEX IF NOT EXISTS mail_gestion_assigne_idx ON mail_gestion (assigne_id, date_message DESC);

CREATE TABLE IF NOT EXISTS mail_gestion_tags (
  cle TEXT NOT NULL REFERENCES mail_gestion(cle) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES mail_tags(id) ON DELETE CASCADE,
  PRIMARY KEY (cle, tag_id)
);

CREATE TABLE IF NOT EXISTS mail_dossier_couleurs (
  chemin TEXT PRIMARY KEY,
  couleur TEXT NOT NULL
);

-- Étiquettes de départ, une seule fois : celles supprimées ensuite ne reviennent pas au redémarrage.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM settings WHERE key = 'mail_tags_init') THEN
    INSERT INTO mail_tags (nom, couleur) VALUES
      ('Billetterie', 'bleu'), ('Remboursement', 'rouge'), ('Sponsor', 'violet'),
      ('Artiste', 'rose'), ('Fournisseur', 'orange'), ('Administration', 'vert')
    ON CONFLICT DO NOTHING;
    INSERT INTO settings (key, value) VALUES ('mail_tags_init', '1');
  END IF;
END $$;
