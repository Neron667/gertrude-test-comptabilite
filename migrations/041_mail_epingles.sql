-- Conversations épinglées en tête de liste, partagées par l'équipe de chaque boîte. 0 = boîte principale.
-- À la création de la table, une seule fois : la mise en page Message, ancien défaut, passe à la mise en page Classique.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'mail_epingles') THEN
    UPDATE users SET mail_prefs = jsonb_set(mail_prefs, '{design}', '"classique"') WHERE mail_prefs->>'design' = 'simple';
    CREATE TABLE mail_epingles (
      compte_id INTEGER NOT NULL DEFAULT 0,
      cle TEXT NOT NULL,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (compte_id, cle)
    );
  END IF;
END $$;
