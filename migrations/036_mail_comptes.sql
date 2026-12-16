CREATE TABLE IF NOT EXISTS mail_comptes (
  id SERIAL PRIMARY KEY,
  adresse TEXT NOT NULL,
  nom TEXT NOT NULL,
  mot_de_passe TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS mail_comptes_adresse_idx ON mail_comptes (LOWER(adresse));

-- Le même email peut arriver dans deux boîtes : son suivi et les couleurs dépendent de la boîte. 0 = boîte principale.
ALTER TABLE mail_gestion ADD COLUMN IF NOT EXISTS compte_id INTEGER NOT NULL DEFAULT 0;
ALTER TABLE mail_gestion_tags ADD COLUMN IF NOT EXISTS compte_id INTEGER NOT NULL DEFAULT 0;
ALTER TABLE mail_dossier_couleurs ADD COLUMN IF NOT EXISTS compte_id INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mail_gestion_compte_pk') THEN
    ALTER TABLE mail_gestion_tags DROP CONSTRAINT IF EXISTS mail_gestion_tags_cle_fkey;
    ALTER TABLE mail_gestion_tags DROP CONSTRAINT IF EXISTS mail_gestion_tags_pkey;
    ALTER TABLE mail_gestion DROP CONSTRAINT IF EXISTS mail_gestion_pkey;
    ALTER TABLE mail_gestion ADD CONSTRAINT mail_gestion_compte_pk PRIMARY KEY (compte_id, cle);
    ALTER TABLE mail_gestion_tags ADD CONSTRAINT mail_gestion_tags_compte_pk PRIMARY KEY (compte_id, cle, tag_id);
    ALTER TABLE mail_gestion_tags ADD CONSTRAINT mail_gestion_tags_gestion_fk
      FOREIGN KEY (compte_id, cle) REFERENCES mail_gestion (compte_id, cle) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mail_dossier_couleurs_compte_pk') THEN
    ALTER TABLE mail_dossier_couleurs DROP CONSTRAINT IF EXISTS mail_dossier_couleurs_pkey;
    ALTER TABLE mail_dossier_couleurs ADD CONSTRAINT mail_dossier_couleurs_compte_pk PRIMARY KEY (compte_id, chemin);
  END IF;
END $$;
