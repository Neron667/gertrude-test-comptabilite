-- Messages qui ne partent pas tout de suite : relecture par un autre membre de l'équipe, envoi programmé, ou les deux.
-- `contenu` garde les champs de la fenêtre de rédaction, `pieces` les fichiers joints conservés dans DATA_DIR/mail-differes/<id>.
CREATE TABLE IF NOT EXISTS mail_differes (
  id SERIAL PRIMARY KEY,
  compte_id INTEGER NOT NULL DEFAULT 0,
  auteur_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  auteur_nom TEXT NOT NULL,
  relecteur_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  relecteur_nom TEXT,
  statut TEXT NOT NULL,
  envoyer_at TIMESTAMPTZ,
  sujet TEXT NOT NULL,
  destinataires TEXT NOT NULL,
  contenu JSONB NOT NULL,
  pieces JSONB NOT NULL DEFAULT '[]'::jsonb,
  note TEXT,
  commentaire TEXT,
  approuve_par TEXT,
  approuve_at TIMESTAMPTZ,
  modifie_par TEXT,
  envoye_at TIMESTAMPTZ,
  erreur TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS mail_differes_a_envoyer_idx ON mail_differes (envoyer_at) WHERE statut = 'programme';
CREATE INDEX IF NOT EXISTS mail_differes_compte_idx ON mail_differes (compte_id, statut);
